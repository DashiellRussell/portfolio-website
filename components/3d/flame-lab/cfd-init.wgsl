// Ambient air at rest in the near-field window.
import { Cfd, toCons } from "./cfd-common.wgsl";

@group(0) @binding(0) var<uniform> cfd: Cfd;
@group(0) @binding(1) var<storage, read_write> dst: array<vec4f>;

@compute @workgroup_size(16, 8)
fn cs_main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  if (any(c >= cfd.n)) { return; }
  dst[c.y * cfd.n.x + c.x] = toCons(vec4f(1.0, 0.0, 0.0, 1.0));
}
