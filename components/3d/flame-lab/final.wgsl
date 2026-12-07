// To the canvas: the scene plus a little threshold-free bloom (every bright
// thing glows in proportion), a fixed exposure, the AgX tone curve (bright
// flame rolls off to white while keeping its hue, instead of clipping flat or
// drifting yellow as with ACES), and blue-ish noise dither against banding.
struct Final {
  res: vec2f,
  exposure: f32,
  bloom: f32,       // bloom mix
  bg: vec3f,
  // Radiance spans orders of magnitude between 1500 K and 4000 K (as in launch
  // footage, where the core blows out and the plume is dim); a power below 1
  // narrows that range before the tone curve, like a log-encoded camera.
  gamma: f32,
  // AgX "look" (as in Blender's Punchy): contrast power and saturation,
  // applied on the curve's output, so the flame keeps its colour as it brightens
  power: f32,
  sat: f32,
  alpha: f32,       // 1: premultiplied alpha out (a transparent canvas), 0: opaque
}

@group(0) @binding(0) var<uniform> fin: Final;
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;

// AgX, Benjamin Wrensch's polynomial fit of Troy Sobotka's curve
fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

fn agx(c: vec3f) -> vec3f {
  let inMat = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let outMat = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let minEv = -12.47393;
  let maxEv = 4.026069;
  var v = inMat * max(c, vec3f(1e-10));
  v = (clamp(log2(v), vec3f(minEv), vec3f(maxEv)) - minEv) / (maxEv - minEv);
  v = agxContrast(v);
  v = pow(max(v, vec3f(0.0)), vec3f(fin.power));
  let luma = dot(v, vec3f(0.2126, 0.7152, 0.0722));
  v = luma + fin.sat * (v - luma);
  // back to the display's primaries; the curve's output is already display-encoded
  return clamp(outMat * v, vec3f(0.0), vec3f(1.0));
}

fn hash(p: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

@fragment
fn fs_main(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / fin.res;
  let sc = textureSampleLevel(scene, linearSampler, uv, 0.0);
  let s = sc.rgb;
  let b = textureSampleLevel(bloom, linearSampler, uv, 0.0).rgb;
  let lin = mix(s, b * 0.2, fin.bloom) * fin.exposure;
  let hdr = pow(max(lin, vec3f(0.0)), vec3f(fin.gamma)) + fin.bg;
  let col = max(agx(hdr) + (hash(pos.xy) - 0.5) / 255.0, vec3f(0.0));
  // premultiplied: as opaque as the brightest channel, so the flame adds its
  // light over the page and empty sky shows the page through; the engine and
  // its vapour (the scene's alpha) cover it
  let a = select(1.0, max(max(col.r, max(col.g, col.b)), sc.a), fin.alpha > 0.5);
  return vec4f(col, a);
}
