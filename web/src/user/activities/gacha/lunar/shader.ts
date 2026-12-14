export const actorVertex = `
attribute vec2 point;
attribute vec4 joints, arms, breeze;
uniform vec4 head, grip, otherGrip, local, hull;
uniform vec4 swimming;
uniform vec4 shoulder;
uniform vec2 elbow, otherElbow;
#ifdef INVITATION
attribute vec3 follow;
uniform vec2 swing;
uniform vec2 hairDrag;
#endif
uniform vec4 chest; // amount, seconds, wind, quiet entry
uniform vec4 frame; // actor origin and scale in clip units
varying vec2 source;
vec2 delta(vec4 pose,vec2 p) {
  return mat2(pose.x,pose.y,-pose.y,pose.x)*p+pose.zw;
}
void main() {
  source = point;
  vec2 posed = point + delta(local,point);
  posed += delta(head,point)*joints.x + delta(shoulder,point)*joints.y;
#ifdef INVITATION
  posed += hairDrag*follow.z;
  posed += mat2(swing.x,swing.y,-swing.y,swing.x)*follow.xy;
#endif
  posed += vec2(joints.w*.42,-1.)*joints.z*chest.x;
  posed += elbow*arms.x + delta(grip,point)*arms.y;
  posed += otherElbow*arms.z + delta(otherGrip,point)*arms.w;
  float phase = chest.y*breeze.w - breeze.z;
  vec2 reaction = vec2(sin(phase),sin(phase+.41))*.63 + .31*chest.z;
  posed += breeze.xy*reaction*chest.w;
  if(swimming.z>0.) {
    vec2 q=(point-swimming.xy)/swimming.zw;
    float flipper=(1.-smoothstep(.06,.178,abs(q.x-.422)))*smoothstep(.48,.80,q.y);
    posed.x += flipper*sin(chest.y*2.8-.12)*chest.w*swimming.z*.037;
    posed.y += flipper*sin(chest.y*2.8-.71)*chest.w*swimming.z*.025;
  }
  posed += delta(hull,posed);
  gl_Position=vec4(frame.xy+posed*frame.zw,0.,1.);
}
`;

export const actorFragment = `
precision highp float;
varying vec2 source;
uniform sampler2D art, closed, projection, eyelids;
uniform vec4 leftBox, rightBox, extent;
uniform vec4 leftIris, rightIris; // centre, thickness and amount closed
uniform vec4 mouth, look;
uniform vec4 expression; // depth, closure, filter radius in source pixels, bow
uniform vec4 rect, patch;
uniform vec4 light, tint;
uniform vec2 water;
uniform vec4 stage;
uniform vec3 sky,key,bounce;
uniform vec4 beam;
uniform float lanternLight;

vec4 ink(vec2 p) { return texture2D(art,(p-rect.xy)/rect.zw); }
vec4 resting(vec2 p) {return texture2D(closed,clamp((p-patch.xy)/patch.zw,0.,1.));}
// Trace both painted contours in a coordinate frame local to THIS eye.
// A blink covers the iris. It should never scale the pupil or pull on the brow.
vec4 eye(vec4 original,vec4 corner,vec4 iris,vec2 limits,float row) {
  vec2 axis=corner.zw-corner.xy;
  float span=length(axis);
  vec2 h=axis/span, down=vec2(-h.y,h.x);
  vec2 p=(source-corner.xy)/span;
  float u=dot(p,h), y=dot(p,down);
  vec2 ends=limits*.01;
  if(u<=ends.x || u>=ends.y || abs(y)>.70) return original;
  vec3 profile=(texture2D(eyelids,vec2((u+.1)/1.2,row)).rgb*255.-128.)*.005;
  float upper=profile.x, lower=profile.y, shut=profile.z;
  float width=clamp(iris.z/span,.074,.165);
  float ceiling=min(-.508,min(upper,shut)-width-.289);
  float floorY=max(max(lower,shut)+.21,.188);
  if(y<ceiling || y>floorY) return original;

  // Leave the rim, hair, spectacle frames and corners in the original drawing.
  float edge=smoothstep(ends.x,ends.x+.073,u)*(1.-smoothstep(ends.y-.073,ends.y,u));
  float motion=smoothstep(.01,.108,y-upper)*smoothstep(.014,.100,lower-y);
  float inside=motion*edge*(1.-smoothstep(.19,.36,distance(source,iris.xy)/span));
  vec4 pupil=original;
  if(inside>0.){
    pupil=ink(source-look.xy*inside);
    float glint=distance(source,iris.xy+look.xy+span*.07*(down-h))/span;
    pupil.rgb+=vec3(.14,.11,.07)*inside*(1.-smoothstep(.024,.079,glint))*look.z;
  }
  float blink=iris.w;
  if(blink<=0.)return pupil;

  // Both lid paintings travel to the SAME edge before their ink is blended.
  // The upper lid leads and the lower rim catches up towards the end.
  float lead=max(0.,min(shut-upper,lower-shut))*blink*(1.-blink);
  float top=mix(upper,shut,blink)+.44*lead;
  float bottom=mix(lower,shut,blink)+.94*lead;
  float softness=.64/span;
  float topMask=1.-smoothstep(top-softness,top+softness,y);
  float baseMask=smoothstep(bottom-softness,bottom+softness,y);
  if(topMask+baseMask==0. && (blink<.58 || y-top>.14)) return pupil;

  // Distribute the exposed skin over the upper fold, keeping the brush width
  // of the lash. Compress only the short cheek-side strip below the lower rim.
  float a=clamp((y-ceiling)/max(.01,top-width-ceiling),0.,1.);
  float b=clamp((floorY-y)/max(.01,floorY-bottom-.03),0.,1.);
  vec2 stepY=down*span;
  float blend=smoothstep(.064,.925,blink);
  float space=smoothstep(.0,.026,bottom-top);
  vec4 lash=resting(source+stepY*((shut-top)*a));
  vec4 up=mix(ink(source+stepY*((upper-top)*a)),lash,blend);
  // Expose the stationary lid fold and glasses as the upper lash passes.
  float clear=smoothstep(width+.008,width+.086,top-y);
  vec4 still=resting(source);
  up=mix(up,still,clear*smoothstep(.008,.252,blink));
#ifdef SPECTACLES
  // The open lashes hide the top rim. Hold it in front as they descend,
  // using the unobstructed glint in the closed portrait.
  float offset=u-(row<.5?.54:.48);
  float wire=row<.5?-.262+.375*offset*offset:-.251+.493*offset*offset;
  float rim=1.-smoothstep(.026,.078,abs(y-wire));
  float through=smoothstep(.009,.23,blink);
  up=mix(up,min(up,still),rim*through);
  up=mix(up,still,smoothstep(.025,.15,wire-y)*through);
#endif
  // A shut-eye painting also contains the downward tips of the lashes.
  // Do not put a second row of those tips on the moving lower rim.
  vec4 below=resting(source+stepY*((shut-bottom+.139*space)*b));
  vec4 low=mix(ink(source+stepY*((lower-bottom+.014*blink)*b)),below,blend);
  vec4 result=pupil*max(0.,1.-topMask-baseMask)+up*topMask+low*baseMask;
  // The lower waterline catches a little of the lash shadow while the iris
  // is being covered. Taper it into the painted corners as the two meet.
  float line=(1.-smoothstep(.006,.039,abs(y-bottom)))*space*
    smoothstep(.028,.21,lower-upper)*smoothstep(.16,.6,blink);
  result.rgb*=1.-vec3(.086,.206,.19)*line;
  // The fine tips belong to the descending lid, including the few strands
  // that briefly cross the iris. The cheek does not carry a second fringe.
  float tip=(1.-smoothstep(.26,.63,dot(lash.rgb,vec3(.27,.59,.14))))*
    smoothstep(.58,.9,blink)*(1.-smoothstep(.067,.132,y-top));
  result=mix(result,lash,tip*(1.-topMask));
  vec2 border=min(source-patch.xy,patch.xy+patch.zw-source);
  float mask=edge*smoothstep(0.,.075*span,min(border.x,border.y))*
    smoothstep(ceiling,ceiling+.073,y)*smoothstep(0.,.105,floorY-y);
  return mix(pupil,result,mask);
}

vec4 lips(vec4 original) {
  vec2 axis=mouth.zw-mouth.xy;
  float span=length(axis);
  vec2 h=axis/span, v=vec2(-h.y,h.x);
  vec2 centre=(mouth.xy+mouth.zw)*.5;
  vec2 p=(source-centre)/span;
  vec2 q=vec2(dot(p,h),dot(p,v));
  float depth=expression.x, close=expression.y;
  if(close==0. && look.w==0.)return original;
  // Preserve the original cheeks outside the painted lip contour.
  if(abs(q.x)>.64||q.y<-.35||q.y>depth+.28)return original;
  float blend=smoothstep(0.,.056,close+look.w)*(1.-smoothstep(.56,.64,abs(q.x)))*
    smoothstep(-.35,-.18,q.y)*(1.-smoothstep(depth+.11,depth+.28,q.y));

  // Smile corners separate. The lower lip travels farther than the upper
  // lip as they meet along a shallow curve on the tilted face.
  close+=.39*q.x*close*(1.-close);
  float x=clamp(q.x/(1.+.063*look.w-.114*close),-.575,.575);
  float tip=smoothstep(.07,.49,abs(x));
  float bow=max(0.,1.-4.*x*x);
  float meeting=.129*depth+expression.w*bow-.017*x;
  float y=q.y+look.w*(.005+.042*tip)-meeting*close;
  vec2 column=centre+span*h*x;
  float gap=max(.09,1.-close), row=y/gap;
  // Uncover skin from above and below the painted mouth. Extending
  // the last texel would streak the gloss down toward the chin.
  float lo=-.18,hi=depth+.115;
  vec4 skin=mix(ink(centre+span*(h*q.x-v*.21)),
    ink(centre+span*(h*q.x*.64+v*(depth+.203-.216*abs(q.x)))),smoothstep(lo,hi,q.y));
  vec4 color=skin;
  float pixel=expression.z/span;
  if(close<.924 && row>lo && row<hi){
    vec4 paint=ink(column+v*span*row);
    // Filter along the lip normal as the painted teeth get thinner.
    if(close>.12){
      float r=min(.089,pixel*(close-.12)/gap);
      paint=.5*paint+.25*(ink(column+v*span*(row-r))+ink(column+v*span*(row+r)));
    }
    float inside=smoothstep(lo,lo+.032,row)*(1.-smoothstep(hi-.032,hi,row));
    color=mix(skin,paint,inside);
  }
  if(close>.63) {
    // A tapered lip seam and a little reflected light stay legible when
    // the last trace of the smile is smaller than a display pixel.
    float dist=y-(1.-close)*depth*.37;
    float soft=max(.018,pixel);
    float halfWidth=.010+.015*tip;
    float line=(1.-smoothstep(.436-soft,.517+soft,abs(x)))*
      (1.-smoothstep(halfWidth-soft,halfWidth+soft,abs(dist)));
    float shadow=bow*(1.-smoothstep(.019,.142,abs(dist-.049)));
    vec4 lip=skin;
    lip.rgb-=vec3(.015,.133,.106)*shadow;
    float glint=1.-smoothstep(.004,.036,length(vec2(x*.47-.04,dist-.065)));
    lip.rgb+=vec3(.06,.142,.118)*glint;
    lip.rgb=mix(lip.rgb,vec3(.37,.053,.05),(.32+.48*tip)*line);
    color=mix(color,lip,smoothstep(.63,.924,close));
  }
  return mix(original,color,blend);
}

vec2 smiling() {
  vec2 h=normalize(mouth.zw-mouth.xy);
  vec2 v=vec2(-h.y,h.x);
  float w=distance(mouth.xy,mouth.zw);
  vec2 p=source-(mouth.xy+mouth.zw)*.5;
  vec2 q=vec2(dot(p,h),dot(p,v))/w;
  float fall=1.-smoothstep(.42,.89,length(q));
  float tip=smoothstep(.09,.47,abs(q.x));
  return source+w*fall*look.w*(v*(tip*.061+q.y*.043)-h*.081*q.x);
}
void main() {
  if(light.w<0.) {
    float offset=2.2;
    float depth=ink(source).a*.32
      + .17*(ink(source+vec2(offset,offset)).a+ink(source+vec2(-offset,offset)).a
      + ink(source+vec2(offset,-offset)).a+ink(source+vec2(-offset,-offset)).a);
    gl_FragColor=vec4(.095,.054,.088,1.)*(-light.w)*depth;
    return;
  }
  vec4 color;
  if(look.w>=0.){
    color=expression.x>0.?lips(ink(source)):ink(smiling());
    color=eye(color,leftBox,leftIris,extent.xy,.25);
    color=eye(color,rightBox,rightIris,extent.zw,.75);
  } else color=ink(source);
  if(water.x>0.&&source.y>water.x-12.) {
    float wave=sin(source.x*.036-water.y*2.2)+.6*sin(source.x*.11+water.y);
    float submerge=smoothstep(-7.,15.,source.y-water.x+5.7*wave);
    color=ink(source+vec2(3.84*wave*submerge,0.));
    color.rgb=mix(color.rgb,color.a*vec3(.10,.275,.55),submerge*.54);
    color*=1.-.87*submerge;
  }
  if(color.a<=.002) discard;
  float focus=1.-smoothstep(0.,light.z,distance(light.xy,source));
  float rim=0.;
  if(tint.w>.001) {
    float d=max(.9,light.z*.018);
    rim=max(0.,color.a-min(ink(source+vec2(-d,-.45*d)).a,ink(source+vec2(.54*d,-d)).a));
    if(stage.z>0.) {
      // Side light reaches the face over the cooler shadows. The lower
      // fabric, curtains or rug return a quieter light onto the figure.
      vec2 q=(source-stage.xy)/stage.zw;
      vec2 eyes=(leftIris.xy+rightIris.xy)*.5;
      float face=1.-smoothstep(.045,.188,length((source-eyes)/stage.zw));
      float low=smoothstep(.52,.99,q.y);
      float lit=1.-smoothstep(.08,.84,q.x);
      float direct=lit*(.71+.11*tint.w)*(1.-.45*low);
      vec3 ambient=mix(sky,key,direct);
      ambient*=mix(vec3(1.),bounce,low*.59);
      float highlight=smoothstep(.84,.98,dot(color.rgb,vec3(.24,.61,.15)));
      ambient=mix(ambient,vec3(1.),.46*face+.27*highlight);
      float edge=max(0.,color.a-ink(source-vec2(3.5*d,1.13*d)).a);
      color.rgb*=ambient;
      color.rgb+=max(vec3(0.),color.a-color.rgb)*key*edge*(.23+.41*lit);
    } else color.rgb*=mix(vec3(1.),vec3(.92,.923,.994),tint.w);
  }
  if(look.w>=0. && lanternLight>.001){
    vec2 q=(source-beam.xy)/beam.zw;
    if(q.x>0. && q.y>0. && q.x<1. && q.y<1.) {
      float edge=1.-smoothstep(.27,.52,length(q-.5));
      // The projection is a defocused sample of the two paper rams on
      // the actual lantern. It is confined to the lit shoulder.
      vec3 flame=texture2D(projection,q).rgb;
      float open=smoothstep(.30,.80,dot(flame,vec3(.23,.68,.09)));
      float a=edge*lanternLight;
      color.rgb*=1.-a*.18*(1.-open);
      color.rgb+=max(vec3(0.),color.a-color.rgb)*a*open*tint.rgb*.33;
    }
  }
  vec3 room=max(vec3(0.),vec3(color.a)-color.rgb);
  color.rgb+=room*tint.rgb*(focus*focus*light.w+(stage.z>0.?.33:.62)*rim*tint.w);
  gl_FragColor=vec4(min(color.rgb,vec3(color.a)),color.a);
}
`;
