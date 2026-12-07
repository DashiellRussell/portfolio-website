// The plume's axis in each column of the emission grid: its brightness-
// weighted centre line, which depth.wgsl treats as the axis of a round jet.
// It follows the jet where the pointer bends it, and eases over frames so the
// turbulent plume doesn't make it jitter. Where a column holds little light it
// relaxes back to the nozzle's axis (y = 0). Also the plume's spread about it
// (brightness-weighted RMS distance), which bounds how far depth.wgsl integrates.
struct Axis {
  size: vec2i,   // emission texels
  span: vec2f,   // the emission grid's extent, domain units (x, full height)
  ease: f32,     // share of the new centre taken per frame
}

@group(0) @binding(0) var<uniform> axis: Axis;
@group(0) @binding(1) var emission: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> centre: array<vec2f>;   // (axis y, spread)

@compute @workgroup_size(64)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x);
  if (x >= axis.size.x) { return; }
  var sw = 0.0;
  var swy = 0.0;
  var swyy = 0.0;
  for (var j = 0; j < axis.size.y; j++) {
    let e = textureLoad(emission, vec2i(x, j), 0).rgb;
    // square root, so the hottest shock doesn't drag the axis to itself
    let w = sqrt(max(dot(e, vec3f(0.2126, 0.7152, 0.0722)), 0.0));
    let y = ((f32(j) + 0.5) / f32(axis.size.y) - 0.5) * axis.span.y;
    sw += w;
    swy += w * y;
    swyy += w * y * y;
  }
  let c = swy / (sw + 1.0);
  let spread = sqrt(max(swyy / (sw + 1.0) - c * c, 0.0));
  centre[x] = mix(centre[x], vec2f(c, spread), axis.ease);
}
