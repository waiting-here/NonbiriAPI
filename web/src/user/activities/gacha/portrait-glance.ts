import { eyelidProfileWidth, eyelidShader } from '@shared/animation/illustration';

export const portraitEyeShader = `
${eyelidShader}
float irisWeight(vec2 p,vec4 box,float row){
  vec2 e=(p-box.xy)/box.zw;
  if(e.x<=0.||e.x>=1.||e.y<=0.||e.y>=1.)return 0.;
  float x=(e.x*${eyelidProfileWidth - 1}.0+.5)/${eyelidProfileWidth}.0;
  vec4 lid=texture2D(lids,vec2(x,row));
  return smoothstep(.06,.25,e.x)*(1.-smoothstep(.76,.94,e.x))
       *smoothstep(lid.a+.015,lid.a+.15,e.y)*(1.-smoothstep(lid.g-.21,lid.g-.065,e.y));
}
vec4 lookingAt(vec2 source,vec2 gaze){
  // Move only the exposed iris. Eyelashes and the closed plate always
  // sample the posed face at the original eye contours.
  vec2 pupil=source;
  if(blink<.68&&dot(gaze,gaze)>0.){
    float weight=irisWeight(source,leftEye,.125)+irisWeight(source,rightEye,.625);
    pupil-=gaze*weight*(1.-smoothstep(.02,.68,blink));
  }
  vec4 color=texture2D(art,pupil);
  color=eyelid(source,leftEye,.125,color);
  return eyelid(source,rightEye,.625,color);
}
`;

// Mirror Sea and Hello, Tomorrow share a 1024 × 1536 character plate and
// two traced eyelids. The caller supplies the neck and the timing of the look.
export const portraitGlance = `
${portraitEyeShader}
const vec2 portraitSize=vec2(1024.,1536.);
float gesture(float t,vec4 keys){
  return smoothstep(keys.x,keys.y,t)-smoothstep(keys.z,keys.w,t);
}
vec2 headSource(vec2 q,vec2 pivot,vec4 span,vec2 neck,float beat,float angle,vec2 lean){
  if(beat==0.)return q;
  vec2 p=q*portraitSize;
  // Rigid across the face, fringe and hair ornaments. Ease into the long
  // locks on either side and finish at the neckline, above the shoulders.
  float w=beat*smoothstep(span.x,span.y,p.x)*(1.-smoothstep(span.z,span.w,p.x))
        *(1.-smoothstep(neck.x,neck.y,p.y));
  if(w==0.)return q;
  float a=w*angle,c=cos(a),s=sin(a);
  vec2 v=p-pivot-w*lean;
  vec2 source=pivot+vec2(c*v.x+s*v.y,-s*v.x+c*v.y);
  // The crown meets the upper crop. Don't stretch the last row of texels.
  source.y=mix(p.y,source.y,smoothstep(0.,26.,p.y));
  return source/portraitSize;
}
vec4 portraitEyes(vec2 source,vec2 gaze){
  return lookingAt(source,gaze/portraitSize);
}
`;
