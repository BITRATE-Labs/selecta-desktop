#version 300 es
precision highp float;
in vec3 in_position;
in vec3 in_normal;
in vec2 in_uv;
uniform mat4 u_model;
uniform mat4 u_view_projection;
uniform mat3 u_normal;
out vec3 v_position;
out vec3 v_normal;
out vec2 v_uv;
out float v_cap;
void main() {
    vec4 world = u_model * vec4(in_position, 1.0);
    v_position = world.xyz;
    v_normal = normalize(u_normal * in_normal);
    v_uv = in_uv;
    v_cap = in_normal.z;
    gl_Position = u_view_projection * world;
}
