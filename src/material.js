import * as THREE from './vendor/three.module.js';
// Color textures are intentionally in display space: the ambient, sun and
// velvet sheen coefficients are fitted to the original photographic texture.
export function equineMaterial(image) {
  const bay = new THREE.Texture(image);
  bay.flipY = false;
  bay.anisotropy = 4;
  bay.needsUpdate = true;
  return new THREE.ShaderMaterial({
    uniforms: { bay: { value: bay }, coat: { value: 0 }, setting: { value: 0 } },
    vertexShader: `
      attribute vec4 illumination;
      varying vec4 vLight;
      varying vec2 vTex;
      #include <skinning_pars_vertex>
      void main(){
        vLight=illumination;
        vTex=uv;
        #include <skinbase_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
      }`,
    fragmentShader: `
      varying vec4 vLight;
      varying vec2 vTex;
      uniform sampler2D bay;
      uniform int coat;
      uniform int setting;
      void main(){
        vec3 c=texture2D(bay,vTex).rgb*255.;
        float hair=smoothstep(42.,113.4286,c.r);
        float tint=smoothstep(8.,55.619,c.r-c.b);
        float gray=dot(c,vec3(.4,.45,.15));
        if(coat==1){
          c=mix(c,gray*vec3(.275,.245,.240)+vec3(8.,8.,9.),tint*.93);
        }else if(coat==2){
          float addRust=(1.-hair)*smoothstep(9.,29.,c.r);
          c=mix(c,c*vec3(1.05,.90,.80)+vec3(12.,2.,0.),tint);
          c+=vec3(29.,10.,4.)*addRust;
        }else if(coat==3){
          c=mix(c,vec3(105.,102.,99.)+gray*.67,smoothstep(24.,78.,c.r)*.90+.1);
        }
        float glint=(.68+.32*hair)*vLight.y;
        vec3 t=c*vLight.x+glint*vec3(1.06,.94,.85)+vLight.z*vec3(.91,.95,1.)+vLight.w*vec3(0.,2.,5.);
        if(setting==0)t+=vec3(t.r*.035,0.,1.5);
        if(setting==2)t.b+=vLight.z*.11;
        gl_FragColor=vec4(t/255.,1.);
      }`,
  });
}
