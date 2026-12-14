import { portraitGlance } from '../portrait-glance';

export const walkingShader = `
precision highp float;
varying vec2 uv;
uniform sampler2D scenery, art, closed, lids, companion, rig, environment, pendant;
uniform vec4 view, heroBox, cloudBox, leftEye, rightEye;
uniform float time, blink, night, characterOnly, backgroundOnly, characterPlate, cloudFront, pendantAngle;
${portraitGlance}
vec4 over(vec4 base,vec4 top){
 float a=top.a+base.a*(1.-top.a);
 return vec4((top.rgb*top.a+base.rgb*base.a*(1.-top.a))/max(.00001,a),a);
}
float wind(float seconds){
 float t=mod(seconds+48.,24.);
 return .12*sin(t*3.14159265/4.)+smoothstep(1.5,4.5,t)*(1.-smoothstep(7.5,12.,t))
   -.5*smoothstep(14.,17.,t)*(1.-smoothstep(19.5,24.,t));
}
float breath(){float t=mod(time,5.8);return smoothstep(0.,2.1,t)*(1.-smoothstep(2.1,5.8,t));}
vec2 displacement(vec2 q){
 vec4 binding=texture2D(rig,q);
 // Hair and coat silhouettes are assembled from separate material plates.
 // Keep only the existing ribcage breath here; the pendant remains a rigid pass.
 return vec2(-.8,-1.9)*binding.b*breath()/vec2(1024.,1536.);
}
vec4 heroColor(vec2 q){
 if(q.x<0.||q.x>1.||q.y<0.||q.y>1.)return vec4(0.);
 vec4 color;
 if(q.y*portraitSize.y<271.){
   // Spot the little cloud before the double blink. The head follows,
   // with the collar, strap and hand held at their painted contacts.
   float t=mod(time,17.6);
   float glance=gesture(t,vec4(5.62,6.03,7.14,7.63));
   float turn=gesture(t,vec4(5.92,6.88,7.38,8.61));
   vec2 source=headSource(q,vec2(453.,261.),vec4(230.,352.,574.,763.),vec2(239.,271.),
                          turn,-.036,vec2(-2.4,1.2));
   color=portraitEyes(source,vec2(-1.6,1.1)*glance);
 }else{
   vec2 source=q;
   // The rig's only remaining displacement is the bounded ribcage.
   if(q.x>.30&&q.x<.53&&q.y>.19&&q.y<.40){
     for(int i=0;i<8;i++)source=mix(source,q-displacement(source),.75);
   }
   color=texture2D(art,source);
 }
 vec2 pivot=vec2(655.,547.);
 vec2 local=q*vec2(1024.,1536.)-pivot;
 float a=pendantAngle;
 vec2 ornament=(mat2(cos(a),-sin(a),sin(a),cos(a))*local+pivot)/vec2(1024.,1536.);
 color=over(color,texture2D(pendant,ornament));
 color.rgb*=mix(vec3(1.),vec3(.64,.71,.84),night);
 return color;
}
void main(){
 vec2 p=view.xy+uv*view.zw;
 vec2 sceneUV=p;
 // Foreground foliage is drawn as leaf plates above repaired sky/branches.
 // Keep trunks and architecture out of the old broad tree deformation fields.
 vec4 color=characterOnly>.5?vec4(0.):texture2D(scenery,sceneUV);
 if(characterOnly<.5){
  float ground=smoothstep(.67,.79,p.y);
  float shade=sin(p.x*37.+p.y*29.+wind(time)*.32)+sin(p.x*71.-p.y*52.+wind(time-.6)*.23);
  color.rgb*=1.+shade*.004*ground*(1.-night*.6);
  // Slow cloud-shadow light crosses the open paving; building outlines stay fixed.
  float daylight=smoothstep(.57,.74,p.y)*(1.-smoothstep(.89,1.,p.y))
    *smoothstep(.12,.32,p.x)*(1.-smoothstep(.86,1.,p.x));
  float cloudLight=sin(p.x*9.-time*.12)*sin(p.y*6.+time*.055);
  color.rgb*=1.+cloudLight*.012*daylight*(1.-night);
  for(int i=0;i<4;i++){
   float n=float(i),t=fract(time/24.+n*.247);
   vec2 center=vec2(.19+n*.205+.035*sin(t*6.283+n),.21+t*.50);
   vec2 v=(p-center)*vec2(1672.,941.);
   float angle=t*6.283+n;
   v=mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*v;
   float leaf=(1.-smoothstep(.7,1.,length(v/vec2(2.3,4.5))))*sin(t*3.14159);
   color.rgb=mix(color.rgb,mix(vec3(.77,.45,.12),vec3(.38,.35,.25),night),leaf*.6);
  }
 }
 vec2 q=(uv-heroBox.xy)/heroBox.zw;
 if(backgroundOnly<.5){
  if(characterOnly<.5){
   float support=exp(-dot((q-vec2(.414,.893))/vec2(.051,.008),(q-vec2(.414,.893))/vec2(.051,.008)));
   float lifted=exp(-dot((q-vec2(.651,.989))/vec2(.067,.014),(q-vec2(.651,.989))/vec2(.067,.014)));
   color.rgb*=1.-.36*support-.13*lifted;
  }
  vec4 cloudLayer=vec4(0.);
  if(characterPlate<.5){
   vec2 offset=vec2(.0025*(sin(time*.55+.8)-sin(.8)),.004*sin(time*.8));
   vec2 cloudUV=(uv-cloudBox.xy-offset)/cloudBox.zw;
   if(cloudUV.x>=0.&&cloudUV.x<=1.&&cloudUV.y>=0.&&cloudUV.y<=1.){
    cloudLayer=texture2D(companion,cloudUV);cloudLayer.rgb*=mix(vec3(1.),vec3(.79,.88,.98),night);
   }
  }
  if(cloudFront<.5)color=over(color,cloudLayer);
  color=over(color,heroColor(q));
  if(cloudFront>.5)color=over(color,cloudLayer);
 }
 gl_FragColor=color;
}
`;
