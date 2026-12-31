// The light behind the page, in the shapes and colours of the company's logo: bands that curve round
// the card, orange to pink on the left and green on the right. During a call, his voice moves them.
const still = matchMedia('(prefers-reduced-motion: reduce)');

const CORNERS = 'attribute vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }';
const VIEW = `
precision highp float;
uniform vec2 size, look, centre;
uniform float time, night, level;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }

void main() {
  float wide = size.x / size.y;
  vec2 p = (gl_FragCoord.xy - .5 * size) / size.y - centre + look * .02;
  // 1 at the sides of the screen, and at its top and bottom
  vec2 q = p / vec2(max(wide, .75) * .5, .5);
  float side = q.x < 0. ? -1. : 1.;
  float turn = atan(q.y, abs(q.x));
  float r = length(q);
  float high = .5 + .5 * sin(turn);

  vec3 colour = mix(mix(vec3(.945, .95, .96), vec3(1.), smoothstep(1.5, .2, r)), mix(vec3(.028, .03, .042), vec3(.075, .08, .105), smoothstep(1.5, .2, r)), night);
  vec3 warm = mix(vec3(1., .2, .5), vec3(1., .5, .04), smoothstep(.15, .8, high));
  vec3 fresh = mix(vec3(.32, .68, .05), vec3(.68, .94, .1), smoothstep(.1, .9, high));
  vec3 tint = side < 0. ? warm : fresh;
  // The gap down the middle of the logo
  float open = smoothstep(.02, .42, abs(q.x));

  for (int i = 0; i < 6; i++) {
    float n = float(i);
    float edge = 1.6 - n * .23
      + .07 * sin(turn * 1.7 + time * .13 + n * .9 + side * .7)
      + .035 * sin(turn * 3.6 - time * .19 + n * 2.1)
      + level * .035 * sin(n * 1.1 + time * 4.2);
    float in_ = edge - r;
    // Broad at the top and thin at the foot, like the logo
    float broad = mix(.1, .34, smoothstep(-1.2, 1.1, turn)) * (1. + level * .25);
    float body = smoothstep(0., .008, in_) * exp(-max(in_, 0.) / broad * 1.25);
    float shine = exp(-abs(in_ - .02) * 55.);
    vec3 band = tint * mix(1.04 - n * .035, .8 - n * .05, night);
    colour = mix(colour, band, body * open * mix(.72, .55, night));
    colour += shine * open * mix(vec3(.13), tint * .1, night);
    // The shadow it throws on the band behind
    colour *= 1. - .1 * open * exp(-abs(in_ + .03) * 26.) * step(in_, 0.);
  }
  colour += (hash(gl_FragCoord.xy) - .5) / 130.;
  gl_FragColor = vec4(clamp(colour, 0., 1.), 1.);
}`;

/** `voice()`: how loud he is now, 0 to 1. `card`: what the bands curve round. */
export function drawLight(canvas, card, voice) {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return; // The page has a painted background of its own.
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, VIEW]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('The background could not be drawn', gl.getAttachedShaders(program).map(shader => gl.getShaderInfoLog(shader)).join('\n'));
    return;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(program, 'at'));
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'at'), 2, gl.FLOAT, false, 0, 0);
  const slot = Object.fromEntries(['size', 'look', 'centre', 'time', 'night', 'level'].map(name => [name, gl.getUniformLocation(program, name)]));

  const darkness = () => (document.documentElement.dataset.theme === 'dark' ? 1 : 0);
  let night = darkness();
  let level = 0;
  const look = [0, 0];
  const goal = [0, 0];
  /** How finely it is drawn; less on a slow computer. */
  let detail = 1;
  let last = 0;
  let slow = 0;

  function fit() {
    const scale = Math.min(devicePixelRatio || 1, 1.5) * detail;
    canvas.width = Math.max(1, Math.round(innerWidth * scale));
    canvas.height = Math.max(1, Math.round(innerHeight * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(time) {
    const wanted = darkness();
    night = still.matches ? wanted : night + (wanted - night) * .08;
    const loud = voice();
    level += (loud - level) * (loud > level ? .2 : .05);
    look.forEach((value, i) => { look[i] = value + (goal[i] - value) * .04; });
    const box = card.getBoundingClientRect();
    gl.uniform2f(slot.size, canvas.width, canvas.height);
    gl.uniform2f(slot.look, look[0], -look[1]);
    gl.uniform2f(slot.centre, 0, .5 - (box.top + box.height / 2) / innerHeight);
    gl.uniform1f(slot.time, still.matches ? 40 : 40 + time / 1000);
    gl.uniform1f(slot.night, night);
    gl.uniform1f(slot.level, level);
    // The photo's layers move against each other too.
    card.style.setProperty('--x', look[0].toFixed(3));
    card.style.setProperty('--y', look[1].toFixed(3));
    card.style.setProperty('--level', level.toFixed(3));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function loop(time) {
    const took = time - last;
    last = time;
    // Several slow pictures in a row: draw it less finely.
    if (took < 200) slow = Math.max(0, slow + (took > 24 ? 1 : -1));
    if (slow > 40 && detail > .35) { detail *= .75; slow = 0; fit(); }
    draw(time);
    requestAnimationFrame(loop);
  }

  addEventListener('resize', () => { fit(); if (still.matches) draw(0); });
  addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    goal[0] = event.clientX / innerWidth - .5;
    goal[1] = event.clientY / innerHeight - .5;
  });
  fit();
  if (still.matches) {
    draw(0);
    new MutationObserver(() => draw(0)).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  } else requestAnimationFrame(loop);
}
