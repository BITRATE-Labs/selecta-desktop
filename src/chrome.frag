#version 300 es
precision highp float;
uniform vec3 u_eye;
uniform sampler2D u_environment;
uniform sampler2D u_art;
uniform float u_roughness;
uniform float u_env_rotation;
uniform float u_exposure;
uniform float u_studio;
uniform float u_front_fill;
in vec3 v_position;
in vec3 v_normal;
in vec2 v_uv;
in float v_cap;
out vec4 fragColor;
const float PI = 3.14159265359;

vec3 environment(vec3 direction) {
    // Lat-long lookup is the intersection direction on an enclosing UV sphere.
    vec2 uv = vec2(atan(direction.z, direction.x)/(2.0*PI)+u_env_rotation,
                   asin(clamp(direction.y,-1.0,1.0))/PI+.5);
    float spread = u_roughness * .04;
    vec3 reflected = texture(u_environment, uv).rgb * .4;
    reflected += texture(u_environment, uv+vec2(spread,0)).rgb * .15;
    reflected += texture(u_environment, uv-vec2(spread,0)).rgb * .15;
    reflected += texture(u_environment, uv+vec2(0,spread)).rgb * .15;
    reflected += texture(u_environment, uv-vec2(0,spread)).rgb * .15;
    // Broad studio lights reveal metal edges even in a dark fluid frame.
    float key = pow(max(dot(direction,normalize(vec3(-.4,.35,1))),0.0), mix(55.0,9.0,u_roughness));
    float strip = pow(max(dot(direction,normalize(vec3(.85,-.15,.6))),0.0), mix(90.0,14.0,u_roughness));
    float horizon = exp(-pow(abs((direction.y+.27)*mix(24.0,8.0,u_roughness)),2.0));
    vec3 studio = vec3(.012,.018,.03) + vec3(.9,.96,1.0)*key*2.8
                + vec3(.65,.8,1.0)*strip*1.8 + vec3(1.0,.98,.95)*horizon*1.3;
    // A broad softbox near the viewer makes the front cap legible in dark scenes.
    float front = pow(max(dot(direction,normalize(vec3(.06,.12,1))),0.0),10.0);
    return reflected * 3.5 + studio * u_studio + vec3(.82,.92,1.0)*front*u_front_fill*1.8;
}
void main() {
    vec3 N = normalize(v_normal);
    vec3 V = normalize(u_eye-v_position);
    if (!gl_FrontFacing) N = -N;
    vec3 R = reflect(-V,N);
    float fresnel = .72 + .28*pow(1.0-max(dot(N,V),0.0),5.0);
    vec3 color = environment(R) * fresnel * u_exposure;
    // Retain the printed dark BIT details on the cap, while bevels remain chrome.
    vec4 art = texture(u_art,v_uv);
    float darkInk = (1.0-smoothstep(.15,.55,max(art.r,max(art.g,art.b)))) * art.a;
    color *= mix(vec3(1.0),vec3(.09,.035,.16),darkInk*smoothstep(.94,.995,v_cap));
    color = color / (vec3(1.0)+color);
    fragColor = vec4(pow(color,vec3(1.0/2.2)),1.0);
}
