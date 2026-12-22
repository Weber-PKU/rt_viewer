// The movement of people and vehicles at any moment, for smooth drawing: the server sends position, yaw and their rates
// every 100 ms (track.py, Poses.motion), and between two of these the movement is the cubic that fits both ends, the rule by
// which the world itself is stored. Used by Simulation and by the realistic view.
import { decode } from './util.js';

export class Motion {
  constructor(sent) {
    this.start = sent.start_ms; this.stop = sent.stop_ms; this.step = sent.step_ms; this.steps = sent.steps;
    this.agents = sent.agents; this.users = sent.users;                                       // rows: the agents, then the users without a body
    this.state = decode(sent.state); this.present = decode(sent.present); this.n = sent.present.shape[1];       // [steps][rows][8], [steps][rows]
    this.pose = Array.from({ length: this.n }, () => ({ x: 0, y: 0, z: 0, yaw: 0, speed: 0, on: false }));     // reused by at()
  }
  clamp(t) { return Math.max(this.start, Math.min(this.stop, t)); }

  // The pose of every row at time t in ms: [{x, y, z, yaw, speed, on}]; the same objects each call.
  at(t) {
    const s = (this.clamp(t) - this.start) / this.step, i = Math.min(Math.floor(s), this.steps - 2), u = s - i, dt = this.step / 1000, X = this.state;
    const cubic = (a, b, q) => {                                                   // value q (0 to 3) between rows a and b; its rate is at q + 4
      const p = X[a + q], d = X[b + q] - p, v0 = dt * X[a + q + 4], v1 = dt * X[b + q + 4];
      return p + u * (v0 + u * (3 * d - 2 * v0 - v1 + u * (v0 + v1 - 2 * d)));
    };
    for (let k = 0; k < this.n; k++) {
      const a = (i * this.n + k) * 8, b = a + this.n * 8, o = this.pose[k];
      o.on = this.present[i * this.n + k] > 0 && (u === 0 || this.present[(i + 1) * this.n + k] > 0);
      if (!o.on) continue;
      o.x = cubic(a, b, 0); o.y = cubic(a, b, 1); o.z = cubic(a, b, 2); o.yaw = cubic(a, b, 3);
      o.speed = Math.hypot(X[a + 4] + u * (X[b + 4] - X[a + 4]), X[a + 5] + u * (X[b + 5] - X[a + 5]));
    }
    return this.pose;
  }

  // The users at the poses last computed: [{id, row, position, yaw, on}].
  usersNow() {
    return this.users.map(({ id, row, mount }) => {
      const p = this.pose[row], c = Math.cos(p.yaw), s = Math.sin(p.yaw);
      return { id, row, on: p.on, yaw: p.yaw, position: [p.x + mount[0] * c - mount[1] * s, p.y + mount[0] * s + mount[1] * c, p.z + mount[2]] };
    });
  }

  // The way of a user over the whole time, as points for a line.
  track(user) {
    const k = user.row, out = [];
    for (let i = 0; i < this.steps; i++) if (this.present[i * this.n + k] > 0) { const a = (i * this.n + k) * 8; out.push([this.state[a], this.state[a + 1], this.state[a + 2]]); }
    return out;
  }
}

// Which users of the new world were chosen in the old one or are new. A crowd gives its users other numbers, so they are told by where they start.
export function sameUsers({ motion, users: old }, now, more) {
  const start = (m, u) => m.present[u.row] > 0 ? [...m.state.slice(u.row * 8, u.row * 8 + 3)] : null, near = (a, b, m) => a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < m && (b.length < 3 || Math.abs(a[2] - b[2]) < m);
  const kept = [...motion.users.filter(u => old.has(u.id)).map(u => start(motion, u)), ...more.map(b => b.at)];
  return new Set(now.users.filter(u => kept.some(k => near(start(now, u), k, 0.05))).map(u => u.id));
}
