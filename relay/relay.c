/*
 * Hush relay: catches the Home key on LG remotes without root (webOS 5+, Developer Mode).
 *
 * Built as the invisible native app com.gsubils.hush.relay: native apps run in the "compositor"
 * group, which may read and write /dev/input (services may not). webOS starts it, it forks into the
 * background and connects to the helper's socket.
 *
 * One channel per remote. The relay grabs the remote (EVIOCGRAB) and forwards every event, untouched,
 * to another input device webOS listens to, except Home (773), which becomes "HOME" on the socket.
 * LG's home screen never even shows.
 *   - IR remote:    "LGE RCU" -> "IoT keypad"
 *   - Magic Remote: "LGE M-RCU - Builtin [0]" -> its twin "[1]"
 * If the target cannot carry the source's keys, that channel only watches and says "IRHOME".
 *
 * Power key: held for at most 800 ms while the helper parks the TV on an empty input ("POWER" /
 * "GO"), so the next power on does not flash a set-top box.
 *
 * Arrow presses are reported as "KEY" (at most one every 300 ms), so the helper can check that the
 * keys it forwards really reach the screen, and let go of the remotes if they do not.
 *
 * Safety: no socket, no grab. It lets go and exits when the helper goes away or says STOP, on any
 * read or write error, or when Home is pressed 5 times in 3 s. A lock keeps a single instance, and
 * the kernel drops the grab even if the process dies.
 *
 * Idea from the relay in Razdva122/clean-your-tv-lg-webos (MIT). Debug over SSH: --check, --foreground.
 */
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

/* input_event on the TV's 32-bit kernel: 16 bytes. */
struct ev { uint32_t sec, usec; uint16_t type, code; int32_t value; };

#define HOME_CODE 773
#define POWER_CODE 116      /* KEY_POWER */
#define POWER_HOLD_MS 800
#define ESCAPE_TAPS 5
#define ESCAPE_WINDOW_MS 3000
#define SOCK_PATH "/tmp/hush/relay.sock"
#define LOCK_PATH "/tmp/hush/relay.lock"
#define NBITS (KEY_MAX / 8 + 1)
#define KEY_REPORT_MS 300

static volatile sig_atomic_t stop_flag = 0;
static int out_fd = STDOUT_FILENO, ctl_fd = STDIN_FILENO; /* helper socket, or stdio when debugging */
static void on_signal(int s) { (void)s; stop_flag = 1; }

static uint64_t now_ms(void) {
  struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static void say(const char *line) {
  if (write(out_fd, line, strlen(line)) < 0) stop_flag = 1; /* the helper is gone */
}

static int find_device(const char *wanted, int flags, int *index) {
  int found = -1;
  *index = -1;
  for (int i = 0; i < 40; i++) {
    char path[64], name[256] = {0};
    snprintf(path, sizeof path, "/dev/input/event%d", i);
    int fd = open(path, flags | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) continue;
    if (ioctl(fd, EVIOCGNAME(sizeof name - 1), name) >= 0 && strcmp(name, wanted) == 0) {
      if (found >= 0) { close(found); close(fd); *index = -1; return -2; } /* ambiguous: leave it alone */
      found = fd; *index = i;
      continue;
    }
    close(fd);
  }
  return found;
}

/* Can `out` carry everything `in` emits? Every event type and code must exist, except up to
 * `spare_keys` keys. With `axes`, the absolute axes must match too. */
static int compatible(int in, int out, int spare_keys, int axes, int *missing) {
  unsigned char a[NBITS], b[NBITS];
  *missing = 0;
  for (int type = 0; type <= EV_MSC; type++) {
    memset(a, 0, sizeof a); memset(b, 0, sizeof b);
    if (ioctl(in, EVIOCGBIT(type, sizeof a), a) < 0 || ioctl(out, EVIOCGBIT(type, sizeof b), b) < 0) return 0;
    if (type == 0) {
      /* REL and ABS are checked by code below: the IR remote declares REL with no axes. */
      a[0] &= ~((1 << EV_REL) | (1 << EV_ABS));
      for (int t = 1; t <= EV_MSC; t++) if ((a[t / 8] >> (t % 8) & 1) && !(b[t / 8] >> (t % 8) & 1)) return 0;
      continue;
    }
    int extra = 0;
    for (size_t i = 0; i < sizeof a; i++) { unsigned char x = a[i] & ~b[i]; while (x) { extra += x & 1; x >>= 1; } }
    if (type == EV_KEY) { *missing = extra; if (extra > spare_keys) return 0; }
    else if (extra) return 0;
  }
  if (axes)
    for (int axis = 0; axis < 2; axis++) {
      struct input_absinfo p, q;
      int ra = ioctl(in, EVIOCGABS(axis), &p), rb = ioctl(out, EVIOCGABS(axis), &q);
      if (ra < 0 && rb < 0) continue;
      if (ra < 0 || rb < 0) return 0;
      if (p.minimum != q.minimum || p.maximum != q.maximum || p.fuzz != q.fuzz || p.flat != q.flat) return 0;
    }
  return 1;
}

/* On exit, release any key still down on the target. */
static void release_keys(int out) {
  unsigned char bits[NBITS] = {0};
  if (ioctl(out, EVIOCGKEY(sizeof bits), bits) < 0) return;
  for (int k = 1; k <= KEY_MAX; k++)
    if (bits[k / 8] & (1 << (k % 8))) {
      struct ev e[2] = {{0, 0, EV_KEY, (uint16_t)k, 0}, {0, 0, EV_SYN, SYN_REPORT, 0}};
      if (write(out, e, sizeof e) < 0) return;
    }
}

struct channel {
  const char *label, *in_name, *out_name;
  int spare_keys, axes;
  int in, out, in_i, out_i, grab, home_down, missing;
};

static struct channel ch[2] = {
  {"ir", "LGE RCU", "IoT keypad", 2, 0, -1, -1, -1, -1, 0, 0, 0},
  {"magic", "LGE M-RCU - Builtin [0]", "LGE M-RCU - Builtin [1]", 0, 1, -1, -1, -1, -1, 0, 0, 0},
};

static void open_channel(struct channel *c) {
  c->in = find_device(c->in_name, O_RDONLY, &c->in_i);
  c->out = find_device(c->out_name, O_RDWR, &c->out_i);
  c->grab = c->in >= 0 && c->out >= 0 && compatible(c->in, c->out, c->spare_keys, c->axes, &c->missing);
  char line[200];
  snprintf(line, sizeof line, "DEVICES %s in=event%d out=event%d %s%s\n", c->label, c->in_i, c->out_i,
           c->grab ? "grab" : (c->in >= 0 ? "watch" : "absent"),
           c->missing ? " (some keys unmapped)" : "");
  say(line);
}

static void grab_channel(struct channel *c) {
  if (!c->grab) return;
  struct ev junk[64];
  while (read(c->in, junk, sizeof junk) > 0) {} /* webOS already got these */
  if (ioctl(c->in, EVIOCGRAB, 1) < 0) { c->grab = 0; say("ERR grab failed\n"); }
}

static void ungrab_channel(struct channel *c) {
  if (!c->grab) return;
  release_keys(c->out);
  ioctl(c->in, EVIOCGRAB, 0);
  c->grab = 0;
}

static int taps = 0;
static uint64_t tap_at[ESCAPE_TAPS];

/* Returns 1 on the escape gesture. */
static int home_released(struct channel *c) {
  if (!c->grab) { say("IRHOME\n"); return 0; } /* webOS saw it too */
  uint64_t t = now_ms();
  int kept = 0;
  for (int k = 0; k < taps; k++) if (t - tap_at[k] <= ESCAPE_WINDOW_MS) tap_at[kept++] = tap_at[k];
  tap_at[kept++] = t; taps = kept;
  if (taps >= ESCAPE_TAPS) { say("ESCAPE\n"); return 1; }
  say("HOME\n");
  return 0;
}

/* Held power key events. */
static struct ev held[128];
static int nheld = 0;
static struct channel *held_ch = 0;
static uint64_t held_until = 0;

static int flush_held(void) {
  int rc = 0;
  if (held_ch && nheld && write(held_ch->out, held, sizeof held[0] * nheld) != (ssize_t)(sizeof held[0] * nheld)) rc = 4;
  nheld = 0; held_ch = 0;
  return rc;
}

/* Drains a channel. Returns 0, or an exit code. */
static int pump(struct channel *c) {
  struct ev e[64], fwd[64];
  int nf = 0;
  ssize_t n = read(c->in, e, sizeof e);
  if (n < 0 && errno == EAGAIN) return 0;
  if (n <= 0 || n % (ssize_t)sizeof e[0]) return 5;
  for (int i = 0; i < n / (ssize_t)sizeof e[0]; i++) {
    if (e[i].type == EV_KEY && e[i].code == HOME_CODE) {
      if (e[i].value == 1) c->home_down = 1;
      else if (e[i].value == 0 && c->home_down) { c->home_down = 0; if (home_released(c)) return 3; }
      continue; /* Home never reaches webOS */
    }
    if (!c->grab) continue;
    if (!held_ch && e[i].type == EV_KEY && e[i].code == POWER_CODE && e[i].value == 1) {
      held_ch = c; held_until = now_ms() + POWER_HOLD_MS; nheld = 0;
      say("POWER\n");
    }
    if (held_ch == c) {
      held[nheld++] = e[i];
      if (nheld == (int)(sizeof held / sizeof held[0])) { int rc = flush_held(); if (rc) return rc; }
    } else fwd[nf++] = e[i];
    if (e[i].type == EV_KEY && e[i].value == 1 &&
        (e[i].code == KEY_UP || e[i].code == KEY_DOWN || e[i].code == KEY_LEFT || e[i].code == KEY_RIGHT)) {
      static uint64_t last_report;
      uint64_t t = now_ms();
      if (t - last_report >= KEY_REPORT_MS) { last_report = t; say("KEY\n"); }
    }
  }
  if (nf && write(c->out, fwd, sizeof fwd[0] * nf) != (ssize_t)(sizeof fwd[0] * nf)) return 4;
  return 0;
}

/* The native app "exits" at once; the relay lives on in its own session. */
static int daemonize(void) {
  pid_t p = fork();
  if (p < 0) return -1;
  if (p > 0) _exit(0);
  setsid();
  int null = open("/dev/null", O_RDWR);
  if (null >= 0) { dup2(null, 0); dup2(null, 1); dup2(null, 2); if (null > 2) close(null); }
  return 0;
}

static int connect_service(void) {
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0) return -1;
  struct sockaddr_un a; memset(&a, 0, sizeof a); a.sun_family = AF_UNIX;
  strncpy(a.sun_path, SOCK_PATH, sizeof a.sun_path - 1);
  if (connect(fd, (struct sockaddr *)&a, sizeof a) < 0) { close(fd); return -1; }
  return fd;
}

int main(int argc, char **argv) {
  int check = argc > 1 && strcmp(argv[1], "--check") == 0;
  int foreground = argc > 1 && strcmp(argv[1], "--foreground") == 0;
  if (!check && !foreground) {
    /* Started by webOS (argv[1] is the launch JSON). */
    if (daemonize() < 0) return 1;
    int lock = open(LOCK_PATH, O_WRONLY | O_CREAT | O_CLOEXEC, 0666);
    if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) < 0) return 0; /* another relay is running */
    int s = connect_service();
    if (s < 0) return 0; /* no helper, no grab */
    out_fd = ctl_fd = s;
  }
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_signal;
  sigaction(SIGTERM, &sa, 0); sigaction(SIGINT, &sa, 0); sigaction(SIGHUP, &sa, 0);
  signal(SIGPIPE, SIG_IGN);

  for (int i = 0; i < 2; i++) open_channel(&ch[i]);
  if (check) return ch[0].grab || ch[1].grab ? 0 : 1;
  if (ch[0].in < 0 && ch[1].in < 0) { say("ERR no remotes\n"); return 2; }
  for (int i = 0; i < 2; i++) grab_channel(&ch[i]);
  {
    char line[80];
    snprintf(line, sizeof line, "READY ir=%s magic=%s\n",
             ch[0].grab ? "grab" : ch[0].in >= 0 ? "watch" : "no",
             ch[1].grab ? "grab" : ch[1].in >= 0 ? "watch" : "no");
    say(line);
  }

  struct pollfd p[3] = {{ctl_fd, POLLIN, 0}, {ch[0].in, POLLIN, 0}, {ch[1].in, POLLIN, 0}};
  int code = 0;
  while (!stop_flag && !code) {
    int wait = 1000;
    if (held_ch) { uint64_t t = now_ms(); wait = held_until > t ? (int)(held_until - t) : 0; }
    int r = poll(p, 3, wait);
    if (held_ch && now_ms() >= held_until) { code = flush_held(); if (code) break; }
    if (r < 0) { if (errno == EINTR) continue; code = 6; break; }
    if (p[0].revents & (POLLHUP | POLLERR | POLLNVAL)) break; /* helper died */
    if (p[0].revents & POLLIN) {
      char b[64]; ssize_t n = read(ctl_fd, b, sizeof b - 1);
      if (n <= 0) break;                                   /* helper closed */
      b[n] = 0; if (strstr(b, "STOP")) break;              /* helper asked to stop */
      if (strstr(b, "GO") && held_ch) { code = flush_held(); if (code) break; }
    }
    for (int i = 0; i < 2 && !code; i++) {
      struct channel *c = &ch[i];
      short rev = p[i + 1].revents;
      if (c->in < 0 || !rev) continue;
      if (rev & (POLLERR | POLLHUP | POLLNVAL)) {
        if (c->grab) { code = 5; break; }                  /* a grabbed remote vanished */
        close(c->in); c->in = -1; p[i + 1].fd = -1;        /* a watched one: ignore */
        continue;
      }
      if (rev & POLLIN) {
        int rc = pump(c);
        if (rc && !c->grab && rc == 5) { close(c->in); c->in = -1; p[i + 1].fd = -1; continue; }
        code = rc;
      }
    }
  }

  flush_held();
  for (int i = 0; i < 2; i++) ungrab_channel(&ch[i]);
  say("EXIT\n");
  return code;
}
