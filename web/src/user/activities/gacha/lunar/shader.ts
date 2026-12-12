export const actorVertex = `
attribute vec2 point;
attribute vec4 joints, arms, breeze;
uniform vec4 head, grip, otherGrip, local, hull;
uniform vec4 swimming;
uniform vec4 shoulder;
uniform vec2 elbow, otherElbow;
#ifdef INVITATION
attribute vec4 follow;
uniform vec4 projectionSwing;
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
  vec2 swing = projectionSwing.zw;
  posed += projectionSwing.xy*follow.x + hairDrag*follow.w;
  posed += mat2(swing.x,swing.y,-swing.y,swing.x)*follow.yz;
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
uniform sampler2D art, closed, projection;
uniform vec4 leftBox, rightBox, leftArc, rightArc;
uniform vec4 leftIris, rightIris; // centre, thickness and amount closed
uniform vec4 shut, lidOffsets, mouth, look;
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
float arch(vec2 v,vec2 across,vec2 down,float lengthPx) {
  float u = dot(v,across)/lengthPx;
  return dot(v,down)/max(.54,pow(max(0.,4.*u*(1.-u)),.69));
}

// Eyelids move along the painted corner-to-corner axis. Only a lash-width
// ribbon is translated. The iris is clipped as the two lids approach.
vec4 eye(vec4 original,vec4 corner,vec4 curve,vec4 iris,vec2 lid,vec2 slope) {
  vec2 axis=corner.zw-corner.xy;
  float span=length(axis);
  vec2 h=axis/span;
  vec2 v=vec2(-h.y,h.x);
  float u=dot(source-corner.xy,h)/span;
  float y=dot(source-corner.xy,v);
  if(u<-.19||u>1.19||abs(y)>span*.78)return original;
  float bow=pow(max(0.,4.*u*(1.-u)),.69);
  float upper=arch(curve.xy-corner.xy,h,v,span)*bow;
  float lower=arch(curve.zw-corner.xy,h,v,span)*bow;
  float target=arch(lid-corner.xy,h,v,span)*bow+(1.-bow)*iris.z+mix(slope.x,slope.y,u);
  float halfLash=iris.z*.5;
  float edge=max(.56,halfLash*.36);
  float thickness=halfLash*(.53+.58*bow);
  float from=min(upper,target)-halfLash*2.42;
  float to=max(lower,target)+halfLash*1.93;
  float coverage=smoothstep(-.115,-.02,u)*(1.-smoothstep(1.015,1.115,u))*
     smoothstep(from,from+halfLash,y)*(1.-smoothstep(to-halfLash,to,y));
  if(patch.z>0. && iris.w>.001) {
    // A tilted eye can extend below the line joining its two corners.
    // Include the lower iris and the fold above the lash, but feather back
    // to the portrait before the boundary of the registered eye patch.
    vec2 border=min(source-patch.xy,patch.xy+patch.zw-source);
    float margin=smoothstep(.0,span*.075,min(border.x,border.y));
    float band=smoothstep(-.19,-.052,u)*(1.-smoothstep(1.052,1.19,u))*
      smoothstep(from-span*.21,from,y)*(1.-smoothstep(to+.055*span,to+.21*span,y));
    coverage=mix(coverage,band,smoothstep(.01,.24,iris.w))*margin;
  }
  if(coverage<=0.) return original;
  float open=smoothstep(upper+halfLash,upper+3.*halfLash,y)*
     (1.-smoothstep(lower-halfLash*1.8,lower+edge,y));
  float inside=(1.-smoothstep(.21,.39,distance(source,iris.xy)/span))*open;
  vec4 col=ink(source-look.xy*inside*(1.-smoothstep(.05,.7,iris.w)));
  float spark=1.-smoothstep(.03,.09,distance(source,iris.xy+h*.07*span-v*.07*span)/span);
  col.rgb+=vec3(.14,.11,.07)*open*spark*look.z;
  if(iris.w<=.001)return col;

  float top=mix(upper,target,iris.w);
  float bottom=mix(lower,target,iris.w*(1.-.46*(1.-iris.w)));
  vec2 line=source-y*v;
  float gap=smoothstep(top,top+edge,y)*(1.-smoothstep(bottom-edge,bottom,y))*
    smoothstep(-.02,.046,u)*(1.-smoothstep(.951,1.02,u))*(1.-smoothstep(.69,.93,iris.w));
  float strip=smoothstep(-thickness-edge,-thickness,y-top)*
       (1.-smoothstep(thickness,thickness+edge,y-top));
  vec4 skin=mix(ink(line+v*from),ink(line+v*to),smoothstep(upper,lower+.01,y));
  vec4 lash=ink(source+v*(upper-top));
  if(patch.z>0.) {
    // Keep the final lash out of the moving lid while it is still open.
    // Sample both sides of the resting lash. The new lid moves towards
    // the arch without borrowing a second lash from the fixed patch.
    float margin=max(3.23*halfLash,.24*span);
    vec2 centre=mix(line,(corner.xy+corner.zw)*.5,.19+.18*smoothstep(.28,.47,abs(u-.5)));
    vec4 above=resting(centre+v*(target-margin));
    vec4 below=resting(centre+v*(target+margin));
    vec4 complexion=mix(above,below,smoothstep(target-margin,target+margin,y));
    complexion=mix(max(above,below),complexion,smoothstep(.15,.44,complexion.g));
    float centreMask=smoothstep(-.121,-.031,u)*(1.-smoothstep(1.02,1.098,u));
    float nearLash=1.-smoothstep(.756*margin,margin,abs(y-target));
    skin=mix(resting(source),complexion,nearLash*centreMask);
    strip*=centreMask;
    vec4 shutLash=resting(source+v*(target-top));
    lash=mix(lash,shutLash,iris.w);
    float inkLine=1.-smoothstep(thickness*.32,thickness*.95,abs(top-y));
    lash.rgb=mix(lash.rgb,min(lash.rgb,vec3(.18,.084,.066)),inkLine*bow);
  } else {
    // An uncovered closed lid uses the surrounding complexion and the same
    // upper lash with a tapered end. No duplicate iris or artificial black line.
    skin.rgb*=1.-.049*(1.-smoothstep(0.,span*.31,abs(y-top)));
    lash.rgb=mix(lash.rgb,min(lash.rgb,vec3(.20,.096,.083)),iris.w*.75);
  }
  vec4 result=mix(mix(skin,col,gap),lash,strip);
  if(patch.z>0.) {
    vec4 still=resting(source);
    // The two corners stay attached. Keep the existing frame of the glasses,
    // outer lashes and strands of hair where they meet the lid.
    float corner=smoothstep(.32,.49,abs(u-.5));
    result=mix(result,mix(original,still,smoothstep(.01,.877,iris.w)),corner);
    result=mix(result,still,smoothstep(.76,.994,iris.w));
  }
  return mix(col,result,coverage*smoothstep(.0,.13,iris.w));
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
    color=eye(color,leftBox,leftArc,leftIris,shut.xy,lidOffsets.xy);
    color=eye(color,rightBox,rightArc,rightIris,shut.zw,lidOffsets.zw);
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
