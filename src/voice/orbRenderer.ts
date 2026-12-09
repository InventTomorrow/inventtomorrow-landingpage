// One procedural surface, one draw call. No textures, downloads, or rendering library.
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const follow = (value: number, target: number, dt: number, seconds: number) => value + (target - value) * (1 - Math.exp(-dt / seconds));

export type OrbState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';
type Mode = { speed: number; glow: number; direction: number };
type ModeKey = keyof Mode;
export interface VoiceLevels { energy?: number; bass?: number; air?: number }
export interface OrbValues extends Mode { energy: number; bass: number; air: number; time: number }
/** What the animator reads each frame to follow a live audio stream. */
export interface VoiceSignal {
  analyser: Pick<AnalyserNode, 'getByteTimeDomainData' | 'getByteFrequencyData'>;
  waveform: Uint8Array<ArrayBuffer>;
  spectrum?: Uint8Array<ArrayBuffer>;
  sampleRate?: number;
}

const QUIET: Mode = { speed: .83, glow: .42, direction: 0 };
const MODES: Record<string, Mode> = {
  idle: QUIET, connecting: QUIET, listening: QUIET, thinking: QUIET,
  user: { speed: .98, glow: .65, direction: -1 },
  speaking: { speed: 1.10, glow: .84, direction: 1 },
};

// Exponential envelopes use elapsed time, so 30, 60, and 120 Hz displays feel alike.
export class OrbMotion {
  state: string;
  values: OrbValues;
  private userHold = 0;
  constructor() {
    this.state = 'idle';
    this.values = { ...MODES.idle, energy: 0, bass: 0, air: 0, time: 0 };
  }
  setState(state: string) { this.state = Object.hasOwn(MODES, state) ? state : 'idle'; }
  step(seconds: number, audio: VoiceLevels = {}) {
    const dt = clamp(Number.isFinite(seconds) ? seconds : 0, 0, .05);
    // Hysteresis keeps faint room noise and gaps between syllables from
    // flickering between the quiet and microphone treatments.
    if (this.state !== 'listening') this.userHold = 0;
    else if ((audio.energy ?? 0) > .065) this.userHold = .22;
    else this.userHold = Math.max(0, this.userHold - dt);
    const target = this.userHold > 0 ? MODES.user : MODES[this.state];
    const values = this.values;
    for (const key of Object.keys(target) as ModeKey[]) values[key] = follow(values[key], target[key], dt, .36);
    for (const key of ['energy', 'bass', 'air'] as const) {
      const level = audio[key];
      const next = clamp(typeof level === 'number' && Number.isFinite(level) ? level : 0);
      values[key] = follow(values[key], next, dt, next > values[key] ? .055 : .24);
    }
    values.time += dt * (values.speed + values.energy * .32);
    return values;
  }
}

// A noise gate avoids visual chatter from room noise. The waveform drives the
// envelope; frequency bands add detail without making the whole sphere jitter.
export function sampleVoice(signal: VoiceSignal | null | undefined): Required<VoiceLevels> {
  if (!signal?.analyser || !signal.waveform?.length) return { energy: 0, bass: 0, air: 0 };
  const { analyser, waveform, spectrum, sampleRate } = signal;
  analyser.getByteTimeDomainData(waveform);
  let sum = 0;
  let mean = 0;
  for (const value of waveform) mean += value;
  mean /= waveform.length;
  for (const value of waveform) sum += ((value - mean) / 128) ** 2;
  const rms = Math.sqrt(sum / waveform.length);
  const energy = clamp((rms - .012) * 6.5);
  if (!energy || !spectrum?.length || !sampleRate) return { energy, bass: 0, air: 0 };
  const bins = spectrum;
  analyser.getByteFrequencyData(bins);
  function band(low: number, high: number) {
    const start = Math.max(1, Math.floor(low / (sampleRate! / 2) * bins.length));
    const end = Math.min(bins.length, Math.ceil(high / (sampleRate! / 2) * bins.length));
    let total = 0;
    for (let i = start; i < end; i++) total += bins[i] / 255;
    return clamp(total / Math.max(1, end - start)) * energy;
  }
  return { energy, bass: band(80, 360), air: band(1500, 3600) };
}

export const VERTEX_SHADER = `
attribute vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

export const FRAGMENT_SHADER = `
precision highp float;
uniform vec2 resolution;
uniform float time;
uniform float energy;
uniform float bass;
uniform float air;
uniform float glow;
uniform float direction;

const float TAU = 6.2831853;
float gaussian(float x) { return exp(-x*x); }

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - resolution) / resolution.y;
  float r = length(uv);
  if (r < .36 || r > .996) { gl_FragColor = vec4(0.,0.,0.,1.); return; }
  float a = atan(uv.y, uv.x);
  float agent = max(direction, 0.);
  float user = max(-direction, 0.);
  float voice = energy * abs(direction);
  // Two overlapping translucent ribbons. Their changing separation creates
  // folds and a sense of depth even when both audio inputs are silent.
  float phase = a - .52*time;
  float swell = .5 + .5*sin(3.*a - 1.7*time);
  float breath = .013*sin(1.15*time);
  float radius = .782 + breath + .024*sin(2.*a-.95*time)
               + .013*sin(3.*a+.74*time) + voice*(.057*direction + .023*swell);
  float d = r - radius;
  float cyanArc = .5+.5*cos(phase-.6);
  float roseArc = .5+.5*cos(phase+1.8+.32*sin(.6*time));
  vec3 indigo = vec3(.18,.13,.82);
  vec3 ice = vec3(.09,.80,1.);
  vec3 rose = vec3(.94,.26,.68);
  vec3 tint = mix(indigo, ice, pow(cyanArc, 2.4));
  tint = mix(tint, rose, pow(roseArc, 3.));
  tint = mix(tint, ice, .36*user);
  tint = mix(tint, rose, .32*agent);

  float ribbonA = .036*sin(2.*phase+.52*sin(a+.7*time)) + .016*sin(5.*a-time);
  float ribbonB = -.042 + .071*sin(3.*a+.86*time) + .017*cos(a-1.4*time);
  ribbonB -= user*energy*(.07+.055*swell);
  ribbonA += agent*energy*(.032+.042*swell);
  float nearA = d-ribbonA;
  float nearB = d-ribbonB;
  float aa = 2./resolution.y;
  float edgeWidth = max(.0045, 1.15*aa);
  float middle = .5*(ribbonA+ribbonB);
  float width = max(.009, .5*abs(ribbonA-ribbonB));
  float sheet = gaussian((d-middle)/(width+.012));
  float strand = (d-middle)/(width+.025);
  float weave = .5+.5*cos(strand*15.+1.8*sin(3.*a-time));
  float glint = pow(.5+.5*cos(2.*a-1.63*time+.48*sin(a+.6*time)), 6.);
  vec3 pearl = mix(tint,vec3(.94,.90,1.),.53);
  vec3 color = tint * (.17+.20*glint) * gaussian(nearA/.083);
  color += tint * sheet * (.17+.19*weave+.14*glint);
  color += tint * (.40+.40*glint) * gaussian(nearA/.024);
  color += pearl * (.52+.70*glint) * gaussian(nearA/edgeWidth);
  color += mix(tint,rose,.38) * (.25+.38*swell) * gaussian(nearB/.023);
  color += pearl * (.25+.35*swell) * gaussian(nearB/edgeWidth);
  // A quieter third strand crosses in front of the broader sheet.
  float thread = .043*sin(2.*a+time)+.023*cos(4.*a-.6*time);
  color += pearl * (.09+.19*glint) * gaussian((d-thread)/edgeWidth);

  // Localized fans of fine particles travel around the perimeter. Speech
  // changes their reach and the direction of the wave passing through them.
  float fan = pow(.5+.5*cos(2.*a-.94*time+.65*sin(a+.4*time)), 2.8);
  float pitch = .018;
  float rowCoord = (nearB+.008)/pitch;
  float row = floor(rowCoord+.5);
  float col = a/TAU*148. - .82*time + row*.16*sin(2.*a+.8*time);
  vec2 bead = vec2((fract(col+.5)-.5)*TAU*r/148., (rowCoord-row)*pitch);
  float reach = .042+.095*fan+user*energy*.075;
  float mask = smoothstep(-reach,-reach+.028,nearB)
             * (1.-smoothstep(.025+agent*energy*.07,.065+agent*energy*.07,nearB));
  float wave = .64+.36*cos(row*.55+3.*a-time*(1.+2.*direction));
  color += pearl * gaussian(length(bead)/max(aa,.0036+air*.0015))
         * mask * (.14+.74*fan) * wave;
  color *= .85+.32*glow;
  color *= 1.-smoothstep(.955,.996,r);
  gl_FragColor = vec4(1.-exp(-1.85*color),1.);
}
`;

interface Surface {
  draw(values: OrbValues): void;
  dispose(): void;
}

function createSurface(canvas: HTMLCanvasElement): Surface | null {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'low-power' });
  if (!gl) return null;
  const shaders: WebGLShader[] = [];
  let program: WebGLProgram | undefined;
  let buffer: WebGLBuffer | undefined;
  function dispose() {
    if (buffer) gl!.deleteBuffer(buffer);
    if (program) gl!.deleteProgram(program);
    for (const shader of shaders) gl!.deleteShader(shader);
  }
  try {
    program = gl.createProgram();
    const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, precision?.precision ? FRAGMENT_SHADER : FRAGMENT_SHADER.replace('highp', 'mediump')]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Shader creation failed.');
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Shader compilation failed.');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Shader linking failed.');
    gl.useProgram(program);
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const uniforms = Object.fromEntries(['resolution', 'time', 'energy', 'bass', 'air', 'glow', 'direction'].map((name) => [name, gl.getUniformLocation(program!, name)]));
    return {
      draw(values) {
        const size = Math.min(1280, Math.max(1, Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 1.5))));
        if (canvas.width !== size || canvas.height !== size) {
          canvas.width = size;
          canvas.height = size;
        }
        gl.viewport(0, 0, size, size);
        gl.useProgram(program!);
        gl.uniform2f(uniforms.resolution, size, size);
        for (const [name, location] of Object.entries(uniforms)) if (name !== 'resolution') gl.uniform1f(location, values[name as keyof OrbValues]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      dispose,
    };
  } catch {
    dispose();
    return null;
  }
}

export interface OrbAnimator {
  setState(state: string): void;
  destroy(): void;
}

/**
 * Draws the orb into a canvas and keeps it moving with the audio.
 *
 * The canvas's parent gets `data-rendered="true"` while the GPU surface is drawing,
 * so the page can hide the CSS fallback ring. Without WebGL the same audio envelope
 * drives CSS custom properties on that parent instead.
 */
export function createOrbAnimator(canvas: HTMLCanvasElement | null | undefined, { readAudio = () => null as VoiceSignal | null } = {}): OrbAnimator {
  const noop: OrbAnimator = { setState() {}, destroy() {} };
  if (!canvas?.getContext) return noop;
  let surface: Surface | null;
  try {
    surface = createSurface(canvas);
  } catch {
    surface = null;
  }
  const field = canvas.parentElement;
  if (!field) return noop;
  // CSS uses the same audio envelope if hardware acceleration is unavailable.
  const fallback: Surface = {
    draw({ direction, energy, time }) {
      field.style.setProperty('--ring-phase', `${time * 25}deg`);
      field.style.setProperty('--ring-scale', String(1 + .016 * Math.sin(time) + direction * energy * .08));
      field.style.setProperty('--ring-hue', `${-direction * energy * 28}deg`);
    },
    dispose() {},
  };
  let active: Surface = surface ?? fallback;
  const motion = new OrbMotion();
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frameId: number | null = null;
  let lastTime: number | null = null;
  let destroyed = false;
  let lost = false;
  let previousDraw = 0;
  const markRendered = () => {
    if (active !== fallback) field.dataset.rendered = 'true';
    else delete field.dataset.rendered;
  };
  markRendered();

  function draw(timestamp: number) {
    frameId = null;
    if (destroyed || lost || document.hidden) return;
    const dt = lastTime === null ? 1 / 60 : Math.min((timestamp - lastTime) / 1000, .05);
    lastTime = timestamp;
    // 60 fps ceiling prevents 120/144 Hz displays from doubling GPU work.
    if (timestamp - previousDraw >= 15 || preference.matches) {
      const elapsed = previousDraw ? Math.min((timestamp - previousDraw) / 1000, .05) : dt;
      previousDraw = timestamp;
      if (!preference.matches) motion.step(elapsed, sampleVoice(readAudio()));
      active.draw(motion.values);
    }
    if (!preference.matches) frameId = requestAnimationFrame(draw);
  }
  function stop() {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    lastTime = null;
    previousDraw = 0;
  }
  function restart() {
    stop();
    if (destroyed || lost || document.hidden) return;
    if (preference.matches) {
      // A static composition, with state colors updated without continuous motion.
      const phase = motion.values.time;
      for (let i = 0; i < 45; i++) motion.step(.05);
      motion.values.time = phase;
      active.draw(motion.values);
    } else frameId = requestAnimationFrame(draw);
  }
  function contextLost(event: Event) {
    event.preventDefault();
    lost = true;
    stop();
    delete field!.dataset.rendered;
  }
  function contextRestored() {
    active.dispose();
    active = createSurface(canvas!) ?? fallback;
    lost = false;
    markRendered();
    restart();
  }
  canvas.addEventListener('webglcontextlost', contextLost);
  canvas.addEventListener('webglcontextrestored', contextRestored);
  document.addEventListener('visibilitychange', restart);
  preference.addEventListener('change', restart);
  const observer = new ResizeObserver(restart);
  observer.observe(canvas);
  restart();
  return {
    setState(state) {
      motion.setState(state);
      if (preference.matches) restart();
    },
    destroy() {
      destroyed = true;
      stop();
      observer.disconnect();
      active.dispose();
      delete field.dataset.rendered;
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', contextRestored);
      document.removeEventListener('visibilitychange', restart);
      preference.removeEventListener('change', restart);
    },
  };
}
