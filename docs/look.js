// Moderne look voor GBA-spellen. Leest alleen mee met het spel en schrijft er nooit iets in terug.
// Aanpassen kan met een gerust hart: zonder dit bestand speelt de app gewoon in het klassieke beeld.
// Leest een kopie van het spelgeheugen en splitst het beeld in lagen. Schrijft nooit iets terug.
(function (root) {
const W = 240, H = 160, N = W * H;
const OBJ = [[[8,8],[16,16],[32,32],[64,64]],[[16,8],[32,8],[32,16],[64,32]],[[8,16],[8,32],[16,32],[32,64]]];
function makeLayers() {
  const L = { ground: new Uint32Array(N), spr: new Uint32Array(N), over: new Uint32Array(N), ui: new Uint32Array(N), out: new Uint32Array(N), foot: new Uint8Array(N), list: [] };
  const pal = new Uint32Array(512), A = new Uint32Array(N), B = new Uint32Array(N), ia = new Uint8Array(N), ib = new Uint8Array(N), inwin = new Uint8Array(N);
  const oamSemi = (oam, dc) => { if (!(dc >> 12 & 1)) return false; for (let i = 0; i < 128; i++) { const a = oam[i * 4]; if ((a >> 10 & 3) === 1 && (a >> 8 & 3) !== 2) return true; } return false; };
  L.render = function (s) {
    const io = new DataView(s.buf, s.ptr + 0x400, 0x400), pr = new Uint16Array(s.buf, s.ptr + 0x800, 512), oam = new Uint16Array(s.buf, s.ptr + 0xC00, 512), vr = new Uint8Array(s.buf, s.ptr + 0x1000, 0x18000);
    for (let i = 0; i < 512; i++) { const c = pr[i]; let r = c & 31, g = (c >> 5) & 31, b = (c >> 10) & 31; g = g << 1 ; r = r << 3 | r >> 2; g = g << 2 | g >> 4; b = b << 3 | b >> 2; pal[i] = (0xFF000000 | b << 16 | g << 8 | r) >>> 0; }
    const dc = io.getUint16(0, true), mode = dc & 7;
    L.mode = mode; L.dc = dc;
    L.ground.fill(pal[0]); L.spr.fill(0); L.over.fill(0); L.ui.fill(0); L.foot.fill(0); L.list.length = 0;
    if (mode) return false;
    // vensters
    const wins = dc >> 13 & 7; let allow = null;
    if (wins) {
      allow = L.allow || (L.allow = new Uint8Array(N)); allow.fill(io.getUint8(0x4A)); if (wins & 4) inwin.fill(0);
      for (let w = 1; w >= 0; w--) if (wins >> w & 1) {
        let x2 = io.getUint8(0x40 + w * 2), x1 = io.getUint8(0x41 + w * 2), y2 = io.getUint8(0x44 + w * 2), y1 = io.getUint8(0x45 + w * 2);
        if (x2 > W || x1 > x2) x2 = W; if (y2 > H || y1 > y2) y2 = H;
        const v = io.getUint8(0x48 + w); for (let y = y1; y < y2; y++) { allow.fill(v, y * W + x1, y * W + x2); if (wins & 4) inwin.fill(1, y * W + x1, y * W + x2); }
      }
    }
    const semi = oamSemi(oam, dc), bc = io.getUint16(0x50, true), bmode = bc >> 6 & 3, mix = bmode || semi;
    if (mix) { A.fill(pal[0]); B.fill(0); ia.fill(5); ib.fill(6); }
    const bgs = []; for (let i = 3; i >= 0; i--) if (dc >> (8 + i) & 1) { const c = io.getUint16(8 + i * 2, true); bgs.push({ i, p: c & 3, c }); }
    const drawBg = (b, dst) => {
      const base = (b.c >> 2 & 3) << 14, map = (b.c >> 8 & 31) << 11, sz = b.c >> 14, e8 = b.c >> 7 & 1;
      const hx = io.getUint16(0x10 + b.i * 4, true) & 511, vy = io.getUint16(0x12 + b.i * 4, true) & 511, mw = sz & 1 ? 511 : 255, mh = sz & 2 ? 511 : 255;
      for (let y = 0; y < H; y++) { const yy = (y + vy) & mh, ty = yy >> 3;
        for (let x = 0; x < W;) { const xx = (x + hx) & mw, tx = xx >> 3;
          let a = map + ((ty & 31) * 32 + (tx & 31)) * 2; if (tx > 31) a += 2048; if (ty > 31) a += (sz & 1 ? 4096 : 2048);
          const t = vr[a] | vr[a + 1] << 8, fy = t & 2048 ? 7 - (yy & 7) : yy & 7, t0 = base + (t & 1023) * (e8 ? 64 : 32) + fy * (e8 ? 8 : 4), pb = e8 ? 0 : (t >> 12) << 4;
          for (let px = xx & 7; px < 8 && x < W; px++, x++) { const fx = t & 1024 ? 7 - px : px; let c = e8 ? vr[t0 + fx] : vr[t0 + (fx >> 1)] >> ((fx & 1) * 4) & 15;
            if (c && t0 < 0x10000) { const o = y * W + x; if (allow && !(allow[o] >> b.i & 1)) continue; if (mix) { B[o] = A[o]; ib[o] = ia[o]; A[o] = pal[pb + c]; ia[o] = b.i; } dst(o, pal[pb + c]); } } } }
    };
    const objs = []; if (dc >> 12 & 1) for (let i = 127; i >= 0; i--) {
      const a0 = oam[i * 4], a1 = oam[i * 4 + 1], a2 = oam[i * 4 + 2], aff = a0 >> 8 & 1; if (!aff && a0 >> 9 & 1) continue; const sh = a0 >> 14, om = a0 >> 10 & 3; if (sh > 2 || om > 2) continue;
      if (om === 2 && !(dc >> 15 & 1)) continue;
      const [w, h] = OBJ[sh][a1 >> 14], dbl = aff && a0 >> 9 & 1; let y = a0 & 255, x = a1 & 511; if (y >= 160) y -= 256; if (x >= 240) x -= 512;
      objs.push({ i, x, y, w, h, bw: dbl ? w * 2 : w, bh: dbl ? h * 2 : h, aff, om, p: a2 >> 10 & 3, t: a2 & 1023, e8: a0 >> 13 & 1, pal: a2 >> 12, hf: !aff && a1 >> 12 & 1, vf: !aff && a1 >> 13 & 1, k: a1 >> 9 & 31 });
    }
    const one = dc >> 6 & 1;
    const drawObj = (o, dst) => {
      let pa = 256, pb = 0, pc = 0, pd = 256; if (o.aff) { const q = o.k * 16, s = v => v << 16 >> 16; pa = s(oam[q + 3]); pb = s(oam[q + 7]); pc = s(oam[q + 11]); pd = s(oam[q + 15]); }
      for (let j = 0; j < o.bh; j++) { const y = o.y + j; if (y < 0 || y >= H) continue;
        for (let i = 0; i < o.bw; i++) { const x = o.x + i; if (x < 0 || x >= W) continue; let u = i, v = j;
          if (o.aff) { const dx = i - o.bw / 2, dy = j - o.bh / 2; u = (pa * dx + pb * dy >> 8) + o.w / 2; v = (pc * dx + pd * dy >> 8) + o.h / 2; if (u < 0 || v < 0 || u >= o.w || v >= o.h) continue; }
          if (o.hf) u = o.w - 1 - u; if (o.vf) v = o.h - 1 - v;
          const stride = one ? (o.w >> 3) * (o.e8 ? 2 : 1) : 32, tile = o.t + (v >> 3) * stride + (u >> 3) * (o.e8 ? 2 : 1), ad = 0x10000 + (tile & 1023) * 32;
          const c = o.e8 ? vr[ad + (v & 7) * 8 + (u & 7)] : vr[ad + (v & 7) * 4 + ((u & 7) >> 1)] >> ((u & 1) * 4) & 15;
          if (c) { const d = y * W + x; if (o.om === 2) { if (!inwin[d]) allow[d] = wobj; continue; } if (allow && !(allow[d] >> 4 & 1)) continue; if (mix) { if (ia[d] !== 4 && ia[d] !== 7) { B[d] = A[d]; ib[d] = ia[d]; } A[d] = pal[256 + (o.e8 ? c : o.pal * 16 + c)]; ia[d] = o.om === 1 ? 7 : 4; } dst(d, pal[256 + (o.e8 ? c : o.pal * 16 + c)]); } } }
    };
    const wobj = io.getUint8(0x4B); for (const o of objs) if (o.om === 2) drawObj(o, null);
    const { ground, spr, over, ui, foot } = L;
    for (let p = 3; p >= 0; p--) {
      for (const b of bgs) if (b.p === p) {
        if (b.i === 0) drawBg(b, (o, c) => { ui[o] = c; });
        else if (b.i === 1) drawBg(b, (o, c) => { over[o] = c; ui[o] = 0; });
        else drawBg(b, (o, c) => { ground[o] = c; spr[o] = 0; over[o] = 0; ui[o] = 0; });
      }
      for (const o of objs) if (o.p === p && o.om !== 2) {
        if (p === 0) drawObj(o, (d, c) => { ui[d] = c; });
        else { L.list.push(o); const f = L.strijd && p < 2 ? 0 : Math.min(255, Math.max(1, o.y + o.bh)); /* levensbalken horen bij het menu: geen schaduw of nachtkleur */ drawObj(o, f ? (d, c) => { spr[d] = c; foot[d] = f; over[d] = 0; ui[d] = 0; } : (d, c) => { ui[d] = c; }); }
      }
    }
    // Doorzichtig, lichter en donkerder: zoals de GBA het zelf mengt.
    if (mix) {
      const ab = io.getUint16(0x52, true), ea = Math.min(16, ab & 31), eb = Math.min(16, ab >> 8 & 31), ey = Math.min(16, io.getUint16(0x54, true) & 31);
      for (let i = 0; i < N; i++) {
        const a = ia[i], sem = a === 7, ka = sem ? 4 : a, kb = ib[i] === 7 ? 4 : ib[i]; const ok = !allow || allow[i] >> 5 & 1;
        const c = A[i]; let cr = c & 255, cg = c >> 8 & 255, cb = c >> 16 & 255;
        if ((sem || (bmode === 1 && ok && bc >> ka & 1)) && kb < 6 && bc >> (8 + kb) & 1) { const d = B[i]; cr = Math.min(255, cr * ea + (d & 255) * eb >> 4); cg = Math.min(255, cg * ea + (d >> 8 & 255) * eb >> 4); cb = Math.min(255, cb * ea + (d >> 16 & 255) * eb >> 4); }
        else if (bmode === 2 && ok && bc >> ka & 1) { cr += (255 - cr) * ey >> 4; cg += (255 - cg) * ey >> 4; cb += (255 - cb) * ey >> 4; }
        else if (bmode === 3 && ok && bc >> ka & 1) { cr -= cr * ey >> 4; cg -= cg * ey >> 4; cb -= cb * ey >> 4; }
        else continue;
        const v = (0xFF000000 | cb << 16 | cg << 8 | cr) >>> 0; if (ui[i]) ui[i] = v; else if (over[i]) over[i] = v; else if (spr[i]) spr[i] = v; else ground[i] = v;
      }
    }
    return true;
  };
  L.check = function (fb) { let bad = 0; for (let i = 0; i < N; i++) { const c = L.ui[i] || L.over[i] || L.spr[i] || L.ground[i]; const f = fb[i], d = Math.abs((c & 255) - (f & 255)) + Math.abs((c >> 8 & 255) - (f >> 8 & 255)) + Math.abs((c >> 16 & 255) - (f >> 16 & 255)); if (d > 16) bad++; } return bad / N; };
  // Elke pixel die afwijkt van het echte beeld wordt letterlijk overgenomen: de basis klopt dus altijd.
  L.fix = function (fb) {
    let bad = 0; const { ground, spr, over, ui } = L;
    for (let i = 0; i < N; i++) { const c = ui[i] || over[i] || spr[i] || ground[i], f = fb[i]; if (Math.abs((c & 255) - (f & 255)) + Math.abs((c >> 8 & 255) - (f >> 8 & 255)) + Math.abs((c >> 16 & 255) - (f >> 16 & 255)) > 16) { bad++; ground[i] = f; spr[i] = over[i] = ui[i] = 0; } }
    return bad / N;
  };
  return L;
}
// Kaartgegevens: welke vakjes water, gras of muur zijn.
const KAART = {
  BPRE: { cb2: 0x030030F4, map: 0x03005040, sb1: 0x03005008, hdr: 0x02036DFC, at: 20, prim: 640, klein: false, veld: 0x080565B4, strijd: 0x08011100 },
  BPEE: { cb2: 0x030022C4, map: 0x03005DC0, sb1: 0x03005D8C, hdr: 0x02037318, at: 16, prim: 512, klein: true, veld: 0x08085E5C, strijd: 0x08038420 } };
function world(s, rom) {
  const Q = KAART[String.fromCharCode(rom.getUint8(0xAC), rom.getUint8(0xAD), rom.getUint8(0xAE), rom.getUint8(0xAF))]; if (!Q) return null;
  const ew = new DataView(s.buf, s.ptr + 0x21000, 0x40000), iw = new DataView(s.buf, s.ptr + 0x19000, 0x8000);
  const rd = (a, f, z) => { const r = a >>> 24; if (r === 2) return ew[f](a & 0x3FFFF, z); if (r === 3) return iw[f](a & 0x7FFF, z); if (r === 8) return rom[f](a & 0x1FFFFFF, z); throw 0; };
  const u32 = a => rd(a, 'getUint32', true), u16 = a => rd(a, 'getUint16', true);
  try {
    const cb2 = u32(Q.cb2), mw = u32(Q.map), mh = u32(Q.map + 4), mp = u32(Q.map + 8), sb = u32(Q.sb1);
    const px = u16(sb), py = u16(sb + 2), lay = u32(Q.hdr), ts1 = u32(lay + 16), ts2 = u32(lay + 20), at1 = u32(ts1 + Q.at), at2 = u32(ts2 + Q.at);
    const mapType = rd(Q.hdr + 0x17, 'getUint8');
    return { Q, mw, mh, px, py, mapType, cb2, ts1, ts2, group: rd(sb + 4, 'getUint8'), num: rd(sb + 5, 'getUint8'),
      at(x, y) { if (x < 0 || y < 0 || x >= mw || y >= mh) return null; const e = u16(mp + (y * mw + x) * 2), id = e & 1023, a = Q.klein ? (id < 512 ? u16(at1 + id * 2) : u16(at2 + (id - 512) * 2)) : id < 640 ? u32(at1 + id * 4) : u32(at2 + (id - 640) * 4); return { id, col: e >> 10 & 3, el: e >> 12, beh: Q.klein ? a & 255 : a & 511, lt: Q.klein ? a >> 12 & 3 : a >> 29 & 3 }; },
      tiles(id) { const t = id < Q.prim ? u32(ts1 + 12) : u32(ts2 + 12); const b = t + (id < Q.prim ? id : id - Q.prim) * 16; return k => u16(b + k * 2); } };
  } catch (e) { return null; }
}
root.GBA = { makeLayers, world, W, H, N };
})(typeof window !== 'undefined' ? window : globalThis);
// De moderne look: tekent de lagen van het spel opnieuw met WebGL2. Verandert niets aan het spel.
(function (root) {
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*.5+.5; gl_Position = vec4(p,0,1); }`;
const HEAD = `#version 300 es
precision highp float; precision highp int; in vec2 uv; out vec4 o; const vec2 R=vec2(240.,160.);\n`;
// Randen gladmaken: eigen uitvoering van het bekende xBR-idee (randrichting kiezen, schuin mengen), met doorzichtigheid.
const XBR = HEAD + `
uniform sampler2D t;
vec4 T(ivec2 c){ c=clamp(c,ivec2(0),ivec2(239,159)); vec4 v=texelFetch(t,c,0); v.rgb*=v.a; return v; }
float D(vec4 a, vec4 b){ vec4 d=abs(a-b); vec3 k=a.rgb-b.rgb; return abs(dot(k,vec3(.299,.587,.114)))*48. + (abs(k.r-k.b)+abs(k.g-k.b))*7. + d.a*60.; }
bool eq(vec4 a, vec4 b){ return D(a,b)<4.; }
void main(){
  vec2 q=vec2(uv.x,uv.y)*R; ivec2 c=ivec2(floor(q)); vec2 f=fract(q);
  vec4 E=T(c), res=E; float best=0.;
  for(int r=0;r<4;r++){
    // x-as en y-as draaien mee, zodat elke hoek 'rechtsonder' wordt
    ivec2 X = r==0?ivec2(1,0):r==1?ivec2(0,1):r==2?ivec2(-1,0):ivec2(0,-1);
    ivec2 Y = ivec2(-X.y,X.x);
    vec2 g=f-.5; vec2 l=vec2(dot(g,vec2(X)),dot(g,vec2(Y)))+.5;
    if(l.x+l.y<.95) continue;
    vec4 F=T(c+X),H=T(c+Y),I=T(c+X+Y),B=T(c-Y),Dd=T(c-X),C=T(c+X-Y),G=T(c-X+Y),F4=T(c+X*2),H5=T(c+Y*2),I4=T(c+X*2+Y),I5=T(c+X+Y*2);
    if(D(E,F)<.5||D(E,H)<.5) continue;
    float e1=D(E,C)+D(E,G)+D(I,H5)+D(I,F4)+4.*D(H,F);
    float e2=D(H,Dd)+D(H,I5)+D(F,I4)+D(F,B)+4.*D(E,I);
    bool ok=(!eq(F,B)&&!eq(F,C))||(!eq(H,Dd)&&!eq(H,G))||(eq(E,I)&&((!eq(F,F4)&&!eq(F,I4))||(!eq(H,H5)&&!eq(H,I5))))||eq(E,G)||eq(E,C);
    if(!(e1<e2&&ok)) continue;
    float ke=D(F,G), ki=D(H,C); float a=l.x+l.y-1.5;
    bool left=2.*ke<=ki&&D(E,G)>.5&&D(Dd,G)>.5, up=ke>=2.*ki&&D(E,C)>.5&&D(B,C)>.5;
    if(left) a=max(a,(l.x*.5+l.y-1.)); if(up) a=max(a,(l.x+l.y*.5-1.));
    float w=smoothstep(-.10,.10,a);
    if(w>best){ best=w; res=mix(E,D(E,F)<=D(E,H)?F:H,w); }
  }
  o=res;
}`;
const COMMON = `
uniform float time, dusk, night, field, battle, buiten; uniform vec2 world, hero;
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ return vn(p)*.55+vn(p*2.1+7.)*.3+vn(p*4.3+3.)*.15; }
`;
const SCENE = HEAD + COMMON + `
uniform sampler2D G,P,O,U,rawP,rawO,foot,mat;
float matB(vec2 q,int c){ return texture(mat,q/R)[c]; }
void main(){
  vec2 q=uv*R; vec2 w=q+world; vec4 m=texelFetch(mat,ivec2(clamp(q,vec2(0),R-1.)),0);
  vec4 g=texture(G,uv); vec3 c=g.rgb;
  vec2 sun=vec2(mix(.55,1.15,dusk), mix(.22,.30,dusk));
  float sh=0.;
  if(field>.5){
    // water
    float blue=smoothstep(.10,.30,c.b-c.r)*m.r;
    if(blue>.01){
      vec2 a=w*.11; vec2 d=vec2(vn(a+vec2(time*.55,time*.2)),vn(a*1.2+vec2(9.-time*.35,time*.4)))-.5;
      vec2 q2=q+d*5.; float still=texelFetch(mat,ivec2(clamp(q2,vec2(0),R-1.)),0).r; 
      vec3 cc=texture(G,mix(q,q2,still)/R).rgb; cc=mix(c,cc,step(.1,cc.b-cc.r));
      float dep=0.; for(int i=1;i<=3;i++) dep+=matB(q+vec2(0,-9*i),0)+matB(q+vec2(9*i,0),0)+matB(q-vec2(9*i,0),0)+matB(q+vec2(0,9*i),0); dep/=12.;
      vec3 deep=mix(vec3(.16,.50,.72),vec3(.05,.24,.50),dep);
      cc=mix(cc,deep,.62)+ (dot(cc,vec3(.33))-.5)*.22;
      float ca=abs(vn(w*vec2(.16,.22)+vec2(time*.5,-time*.3))-vn(w*vec2(.19,.17)-vec2(time*.4,time*.25)));
      float line=smoothstep(.09,.0,ca); float gl=line*line*smoothstep(.35,.8,vn(w*.06+time*.12));
      cc+=vec3(.75,.95,1.)*gl*.42*(1.-night*.6);
      float edge=1.-smoothstep(.0,1.,matB(q+vec2(0,-5.),0)); cc*=1.-.35*edge;
      cc+=vec3(1.,.55,.25)*gl*.5*dusk;
      c=mix(c,cc,blue);
    }
    // fijne structuur op gras en paden
    float open=(1.-m.r)*(1.-m.b);
    float n=fbm(w*1.6)-.5; float grass=smoothstep(.03,.15,c.g-max(c.r,c.b)*.95);
    c*=1.+open*(n*.10+(vn(w*vec2(3.1,.9))-.5)*.09*grass);
    c=mix(c,pow(c,vec3(1.25))*vec3(.92,1.02,.66),grass*.75);
    // schaduw van gebouwen, bomen en hekken
    if(m.b<.5){ float s=0.; for(int i=0;i<7;i++){ float k=float(i)*1.7+.8; vec2 b=q-sun*k*1.5; float v=matB(b,2); s=max(s,v*(1.-k/14.)); }
      float ao=0.; for(int i=0;i<8;i++){ float a=float(i)*.785; ao+=matB(q+vec2(cos(a),sin(a))*4.5,2); } sh=max(s*.62,ao/8.*.45)*(1.-m.r*.4); }
  }
  // schaduw van poppetjes, met hun eigen vorm
  float ps=0.;
  for(int i=0;i<30;i++){ float k=float(i)*(battle>.5?2.:.9)+.4; vec2 b=q-vec2(k*sun.x,k*sun.y+k); if(b.x<0.||b.y<0.||b.x>=R.x||b.y>=R.y) continue;
    float f=texelFetch(foot,ivec2(b),0).r*255.; if(f>0.5&&abs(f-2.-(b.y+k))<(battle>.5?1.6:1.1)) ps=max(ps,texture(P,b/R).a*(1.-k/70.)); }
  if(field+battle>.5) sh=max(sh,ps*.5);
  c*=mix(vec3(1.),mix(vec3(.30,.36,.62),vec3(.42,.26,.46),dusk),sh*(1.-night*.45));
  // reliëf: licht van linksboven langs randen
  if(field>.5){ vec2 e=vec2(.9)/R; float a=dot(texture(G,uv-e).rgb,vec3(.333)),b=dot(texture(G,uv+e).rgb,vec3(.333)); c*=1.+clamp(b-a,-.3,.3)*-.22*m.b; }
  vec4 p=texture(P,uv);
  if(p.a>.0&&field+battle>.5){ vec2 e=vec2(1.1)/R; float rim=clamp(p.a-texture(P,uv-e).a,0.,1.); p.rgb+=p.a*rim*mix(vec3(.30,.28,.20),vec3(.55,.28,.10),dusk)*(1.-night*.7); }
  c=c*(1.-p.a)+p.rgb;
  vec4 v=texture(O,uv);
  if(field>.5){ float os=0.; for(int i=1;i<=3;i++) os+=texture(O,(q-vec2(1.0,1.6)*float(i))/R).a; c*=1.-.14*os/3.*(1.-v.a);
    float gr=smoothstep(.04,.2,v.g-max(v.r,v.b)); v.rgb*=mix(vec3(1.),vec3(.95,1.03,.82),gr); }
  c=c*(1.-v.a)+v.rgb;
  float em=0.;
  if(field>.5){
    // wolkenschaduw en zonlicht
    float outd=m.a; float cl=smoothstep(.42,.72,fbm(w*.011+vec2(time*.035,time*.012)));
    vec3 day=mix(vec3(1.02,1.0,.95),vec3(.74,.83,.98),cl*.75);
    vec3 dk=mix(vec3(1.22,.86,.62),vec3(.80,.60,.74),cl*.8);
    vec3 ng=vec3(.25,.33,.62);
    float l=dot(c,vec3(.299,.587,.114));
    // ramen geven 's avonds licht
    float win=0.; vec3 g0=texture(G,uv).rgb; float cand=smoothstep(.16,.30,g0.b-g0.r)*smoothstep(.55,.7,g0.b)*texelFetch(mat,ivec2(q),0).g*outd*(1.-m.r)*(1.-p.a)*(1.-v.a);
    if(cand>.01&&night+dusk>.01){ float L0=0.,R0=0.,T0=0.,B0=0.; for(int i=1;i<=13;i++){ float k=float(i); 
      vec4 d4=vec4(dot(texture(G,(q-vec2(k,0))/R).rgb,vec3(.333)),dot(texture(G,(q+vec2(k,0))/R).rgb,vec3(.333)),dot(texture(G,(q-vec2(0,k))/R).rgb,vec3(.333)),dot(texture(G,(q+vec2(0,k))/R).rgb,vec3(.333)));
      L0=max(L0,step(d4.x,.42)); R0=max(R0,step(d4.y,.42)); if(i<10){ T0=max(T0,step(d4.z,.42)); B0=max(B0,step(d4.w,.42)); } } win=cand*L0*R0*T0*B0; } em=win*max(night,dusk*.55);
    vec3 lit=mix(mix(day,dk,dusk),ng,night); lit=mix(mix(vec3(.95,.93,.90),vec3(1.04,.86,.72),dusk),lit,outd); if(outd<.5) lit=mix(lit,vec3(.62,.58,.72),night);
    float r=length((q-hero)*vec2(1.,1.15)); lit+=vec3(1.0,.66,.32)*night*.72*exp(-r*r/1900.);
    c=mix(vec3(l),c,mix(1.10,.85,night))*lit;
    c=mix(c,vec3(1.35,.95,.48)*(.75+.35*l),em);
  } else if(battle>.5){ float l=dot(c,vec3(.299,.587,.114)); vec3 lit=mix(mix(vec3(.95,.95,.93),vec3(1.06,.80,.62),dusk),vec3(.40,.46,.66),night); c=mix(vec3(l),c,mix(1.08,.80,night))*lit; c*=1.+.10*(1.-uv.y); }
  o=vec4(c,1.);
}`;
const BLUR = HEAD + `uniform sampler2D t; uniform vec2 d; uniform float th; void main(){ vec3 s=vec3(0); float k=0.; for(int i=-6;i<=6;i++){ float w=exp(-float(i*i)/14.); vec3 c=texture(t,uv+d*float(i)).rgb; c=max(c-th,0.)/(1.-th); s+=c*w; k+=w; } o=vec4(s/k,1.); }`;
const FINAL = HEAD + COMMON + `
uniform sampler2D scene,soft,bloom,U,old; uniform float split; 
void main(){
  vec2 u=vec2(uv.x,1.-uv.y); 
  if(u.x<split){ o=vec4(texelFetch(old,ivec2(min(u*R,R-1.)),0).rgb,1.); return; }
  vec2 q=u*R; vec3 c=texture(scene,u).rgb;
  if(field*buiten>.5){ float d=smoothstep(.25,.52,abs(u.y-.53)); c=mix(c,texture(soft,u).rgb,d*.85); }
  if(field+battle>.5){
    c+=texture(bloom,u).rgb*mix(mix(.16,.34,dusk),.8,night);
    vec2 w=q+world*.9;
    if(field*buiten>.5){ // stofjes overdag, vuurvliegjes 's nachts
      float pt=0.; for(int i=0;i<3;i++){ float fi=float(i); vec2 g=(w+vec2(sin(time*.4+fi*2.)*8.+time*(3.+fi),cos(time*.33+fi)*7.-time*1.5))/(46.-fi*9.); vec2 id=floor(g); float h=h21(id+fi*17.); vec2 ce=vec2(.2)+.6*vec2(h,fract(h*57.)); float tw=.5+.5*sin(time*(1.+h*2.)+h*40.); pt+=smoothstep(mix(.035,.05,night),0.,length(fract(g)-ce))*step(.55,h)*tw; }
      c+=pt*mix(vec3(1.,.95,.75)*.45,vec3(.75,1.,.35)*1.1,night);
      float ray=smoothstep(.45,.95,vn(vec2((u.x*1.5+u.y*.8)*5.+world.x*.004,time*.07)))*(1.-u.y)*(1.-u.x*.6); c+=ray*mix(vec3(1.,.93,.75),vec3(1.,.55,.25),dusk)*mix(.10,.16,dusk)*(1.-night);
    }
    c*=1.-.24*pow(length(u-.5)*1.25,2.6);
    c=c/(1.+max(c-.85,0.)*.55); c=mix(c,c*c*(3.-2.*c),.22);
  }
  vec4 ui=texture(U,u); if(field+battle>.5) c*=1.-.28*texture(U,u-vec2(1.2,1.6)/R).a*(1.-ui.a);
  c=c*(1.-ui.a)+ui.rgb; o=vec4(c,1.);
}`;
root.Look = function (canvas, S = 6) {
  const OW = 240 * S, OH = 160 * S;
  canvas.width = OW; canvas.height = OH;
  const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: !!root.LOOK_TEST, powerPreference: 'high-performance' }); if (!gl) throw new Error('WebGL2 ontbreekt');
  const prog = fs => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); gl.attachShader(p, h); } gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p); const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = [gl.getUniformLocation(p, a.name), a.type]; } return { p, u }; };
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const tex = (w, h, f, type) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); const fl = f ? gl.LINEAR : gl.NEAREST; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fl); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, fl); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, type || gl.RGBA, w, h, 0, type ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, null); return t; };
  const rt = (w, h) => { const t = tex(w, h, true), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return { t, f, w, h }; };
  const px = prog(XBR), ps = prog(SCENE), pb = prog(BLUR), pf = prog(FINAL);
  const raw = { ground: tex(240, 160), spr: tex(240, 160), over: tex(240, 160), ui: tex(240, 160), old: tex(240, 160), mat: tex(240, 160, true), foot: tex(240, 160, false, gl.R8) };
  const hi = { ground: rt(OW, OH), spr: rt(OW, OH), over: rt(OW, OH), ui: rt(OW, OH) }, scene = rt(OW, OH), s1 = rt(OW / 3, OH / 3), s2 = rt(OW / 3, OH / 3), b1 = rt(OW / 6, OH / 6), b2 = rt(OW / 6, OH / 6);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const up = (t, a, r) => { gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 240, 160, r ? gl.RED : gl.RGBA, gl.UNSIGNED_BYTE, r ? a : new Uint8Array(a.buffer, a.byteOffset, 240 * 160 * 4)); };
  const draw = (pr, dst, texs, uni) => { gl.useProgram(pr.p); gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.f : null); gl.viewport(0, 0, dst ? dst.w : OW, dst ? dst.h : OH); let i = 0; for (const k in texs) if (pr.u[k]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texs[k]); gl.uniform1i(pr.u[k][0], i++); } for (const k in uni) if (pr.u[k]) { const v = uni[k]; v.length ? gl.uniform2f(pr.u[k][0], v[0], v[1]) : gl.uniform1f(pr.u[k][0], v); } gl.activeTexture(gl.TEXTURE0); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const mat = new Uint32Array(GBA.N); let kx = 0, ky = 0;
  // Koppelt de kaart van het spel aan de pixels op het scherm. Geeft de plek in de wereld terug.
  const seen = new Map();
  function readMap(s, w, LG) {
    const io = new DataView(s.buf, s.ptr + 0x400, 0x400), vr = new Uint16Array(s.buf, s.ptr + 0x1000, 0x8000);
    const hx = io.getUint16(0x14, true), vy = io.getUint16(0x16, true), sx = hx & 15, sy = (vy - 8) & 15;
    const mapB = [0, 1, 2, 3].map(i => (io.getUint16(8 + i * 2, true) >> 8 & 31) << 10);
    let bs = -1, bk = [0, 0];
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { let sc = 0;
      for (let ty = 1; ty < 9; ty += 2) for (let tx = 1; tx < 14; tx += 2) { const X = w.px + tx + i, Y = w.py + ty + 2 + j; const a = w.at(X, Y); if (!a) continue;
        const x0 = tx * 16 - sx, y0 = (ty) * 16 + 8 - sy; const col = (x0 + hx) >> 3 & 31, rw = (y0 + vy) >> 3 & 31; const v = vr[mapB[a.lt === 0 ? 2 : 3] + rw * 32 + col]; if (v === w.tiles(a.id)(0)) sc++; }
      if (sc > bs || (sc === bs && i === 0 && j === 0)) { bs = sc; bk = [i, j]; } }
    const outd = [1, 2, 3, 5, 6].includes(w.mapType) ? 255 : 0; 
    for (let ty = -1; ty < 11; ty++) for (let tx = 0; tx < 16; tx++) { const a = w.at(w.px + tx + bk[0], w.py + ty + 2 + bk[1]); const b = a ? a.beh : 0;
      const water = a && b >= 0x10 && b <= 0x1B ? 255 : 0, solid = a && a.col && !water ? 255 : 0, c = ((outd << 24) | (solid << 16) | (solid << 8) | water) >>> 0;
      for (let y = Math.max(0, ty * 16 + 8 - sy); y < Math.min(160, ty * 16 + 24 - sy); y++) { const x0 = Math.max(0, tx * 16 - sx), x1 = Math.min(240, tx * 16 + 16 - sx); if (x1 > x0) mat.fill(c, y * 240 + x0, y * 240 + x1); } }
    // Grondkleuren herkennen, zodat schaduw de echte vorm volgt en niet het hele vakje.
    const G = LG.ground, cnt = new Map(); let open = 0; for (let i = 0; i < GBA.N; i++) if (!(mat[i] & 0xFF00) && !(mat[i] & 255)) { open++; cnt.set(G[i], (cnt.get(G[i]) || 0) + 1); }
    for (const [k, n] of cnt) if (n > open * .02) seen.set(k, 600); for (const [k, n] of seen) n > 1 ? seen.set(k, n - 1) : seen.delete(k);
    if (outd) for (let i = 0; i < GBA.N; i++) if (mat[i] & 0xFF00 && seen.has(G[i]) && !LG.over[i]) mat[i] = (mat[i] & 0xFF00FFFF) >>> 0;
    return { pos: [(w.px + bk[0]) * 16 + sx, (w.py + bk[1]) * 16 + sy], score: bs };
  }
  const st = { time: 0, dusk: 0, night: 0, split: 0, info: {} }; const empty = new Uint32Array(GBA.N);
  st.render = (L, s, w, fb) => {
    const cb = w ? w.cb2 & ~1 : 0; L.strijd = !!w && cb === w.Q.strijd;
    const okL = L.render(s), bad = okL ? L.fix(fb) : 1;
    const inField = !!(okL && w && cb === w.Q.veld), inBattle = !!(okL && w && cb === w.Q.strijd);
    let pos = [0, 0], score = 0; if (inField) { const r = readMap(s, w, L); pos = r.pos; score = r.score; } else mat.fill(0xFF000000);
    const layered = inField || inBattle;
    up(raw.ground, layered ? L.ground : fb); up(raw.spr, layered ? L.spr : empty); up(raw.over, layered ? L.over : empty); up(raw.ui, layered ? L.ui : empty); up(raw.old, fb); up(raw.mat, mat); up(raw.foot, L.foot, true);
    for (const k of ['ground', 'spr', 'over', 'ui']) draw(px, hi[k], { t: raw[k] }, {});
    const U = { time: st.time, dusk: st.dusk, night: st.night, field: inField ? 1 : 0, battle: inBattle ? 1 : 0, buiten: inField && [1, 2, 3, 5, 6].includes(w.mapType) ? 1 : 0, world: pos, hero: [120, 78], split: st.split };
    draw(ps, scene, { G: hi.ground.t, P: hi.spr.t, O: hi.over.t, foot: raw.foot, mat: raw.mat }, U);
    draw(pb, s1, { t: scene.t }, { d: [1.6 / OW, 0], th: 0 }); draw(pb, s2, { t: s1.t }, { d: [0, 1.6 / OH], th: 0 });
    draw(pb, b1, { t: s2.t }, { d: [7 / OW, 0], th: st.night > .5 ? .45 : .8 }); draw(pb, b2, { t: b1.t }, { d: [0, 7 / OH], th: 0 });
    draw(pf, null, { scene: scene.t, soft: s2.t, bloom: b2.t, U: hi.ui.t, old: raw.old }, U);
    st.info = { bad, inField, inBattle, score, pos };
  };
  st.gl = gl; st.schaal = S;
  st.weg = () => gl.getExtension('WEBGL_lose_context')?.loseContext();
  return st;
};
})(window);

/* ---------- koppeling met de app ---------- */
(function (root) {
const klok = () => { const d = new Date(), u = d.getHours() + d.getMinutes() / 60; const t = (a, b) => Math.min(1, Math.max(0, (u - a) / (b - a)));
  const night = u >= 12 ? t(20.5, 21.5) : 1 - t(6, 7); const dusk = Math.max(0, (u >= 12 ? t(17, 18.5) : u < 8 ? 1 - t(7, 8) : 0) - night); return [dusk, night]; };
// Maakt een tweede beeld bovenop het gewone beeld. Geeft null als dit apparaat het niet kan.
root.ModerneLook = function (lcd, opts = {}) {
  const box = document.createElement('div'); box.id = 'mooi'; lcd.after(box);
  let look = null, cv = null, L = GBA.makeLayers(), vorige = 0, S = opts.schaal || 6, traag = 0, goed = 0, dood = false, eerste = true, hek = null, opRij = 0;
  S = Math.max(3, Math.min(S, Math.ceil((lcd.clientWidth || 1440) * (root.devicePixelRatio || 1) / 240)));
  const maak = () => { cv?.remove(); cv = document.createElement('canvas'); cv.setAttribute('aria-label', 'Spelbeeld'); box.append(cv);
    const dit = cv; cv.addEventListener('webglcontextlost', e => { e.preventDefault(); if (dit !== cv) return; look = null; box.hidden = true; }); look = root.Look(cv, S); eerste = true; hek = null; };
  const me = { licht: 'klok', get info() { return look?.info; }, get schaal() { return S; }, get look() { return look; }, L,
    // m: motor (mGBA), rom: DataView op het spel. true = getekend.
    teken(m, rom, fb32) {
      if (dood) return false;
      try {
        if (!look) maak();
        const nu = performance.now(), dt = Math.min(100, nu - vorige); vorige = nu;
        const doel = { dag: [0, 0], avond: [1, 0], nacht: [0, 1] }[me.licht] || klok(), k = eerste ? 1 : Math.min(1, dt / 330); eerste = false;
        look.dusk += (doel[0] - look.dusk) * k; look.night += (doel[1] - look.night) * k; look.time += dt / 1000;
        m._gs_state_save(); const s = { ptr: m._gs_state_ptr(), buf: m.HEAPU8.buffer };
        look.render(L, s, GBA.world(s, rom), fb32); box.hidden = false;
        // Te zwaar voor dit apparaat? Dan een stap minder scherp. Het hek zegt of de videochip het vorige beeld al af had.
        const gl = look.gl, klaar = !hek || gl.clientWaitSync(hek, 0, 0) !== gl.TIMEOUT_EXPIRED, reken = performance.now() - nu;
        if (hek) gl.deleteSync(hek); hek = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
        if (dt > 8 && dt < 100) { if (!klaar || reken > 15) traag++; else goed++; }
        if (traag + goed >= 120) { opRij = traag > 40 ? opRij + 1 : 0; traag = goed = 0; if (opRij >= 2 && S > 3) { S--; opRij = 0; const o = look; look = null; o.weg(); } }
        return true;
      } catch (e) { console.warn('moderne look uit:', e); dood = true; box.hidden = true; return false; }
    },
    stop() { box.remove(); look?.weg(); look = null; dood = true; } };
  return me;
};
root.ModerneLook.kan = id => id === 'BPRE' || id === 'BPEE';
root.ModerneLook.klok = klok;
})(window);

/* ---------- DS HD-2D look (2x HD 3D vanuit NooDS + WebGL2 HD-2D shader) ---------- */
(function (root) {
const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*.5+.5; gl_Position = vec4(p,0,1); }`;
const H3 = `#version 300 es
precision highp float; precision highp int; in vec2 uv; out vec4 o;\n`;

// 1. xBR-randgladmaker: 512x384 -> 1024x768 (zachte schuine randen zonder blur)
const DS_XBR = H3 + `
uniform sampler2D t; uniform vec2 R;
vec3 T(ivec2 c){ return texelFetch(t, clamp(c, ivec2(0), ivec2(R)-1), 0).rgb; }
float D(vec3 a, vec3 b){ vec3 k=a-b; return abs(dot(k,vec3(.299,.587,.114)))*48. + (abs(k.r-k.b)+abs(k.g-k.b))*7.; }
bool eq(vec3 a, vec3 b){ return D(a,b)<3.5; }
void main(){
  vec2 q=uv*R; ivec2 c=ivec2(floor(q)); vec2 f=fract(q);
  vec3 E=T(c), res=E; float best=0.;
  for(int r=0;r<4;r++){
    ivec2 X=r==0?ivec2(1,0):r==1?ivec2(0,1):r==2?ivec2(-1,0):ivec2(0,-1);
    ivec2 Y=ivec2(-X.y,X.x);
    vec2 g=f-.5; vec2 l=vec2(dot(g,vec2(X)),dot(g,vec2(Y)))+.5;
    if(l.x+l.y<.95) continue;
    vec3 F=T(c+X),Hc=T(c+Y);
    if(D(E,F)<.4||D(E,Hc)<.4) continue;
    vec3 I=T(c+X+Y),B=T(c-Y),Dd=T(c-X),C=T(c+X-Y),G=T(c-X+Y),F4=T(c+X*2),H5=T(c+Y*2),I4=T(c+X*2+Y),I5=T(c+X+Y*2);
    float e1=D(E,C)+D(E,G)+D(I,H5)+D(I,F4)+4.*D(Hc,F);
    float e2=D(Hc,Dd)+D(Hc,I5)+D(F,I4)+D(F,B)+4.*D(E,I);
    bool ok=(!eq(F,B)&&!eq(F,C))||(!eq(Hc,Dd)&&!eq(Hc,G))||(eq(E,I)&&((!eq(F,F4)&&!eq(F,I4))||(!eq(Hc,H5)&&!eq(Hc,I5))))||eq(E,G)||eq(E,C);
    if(!(e1<e2&&ok)) continue;
    float ke=D(F,G), ki=D(Hc,C); float a=l.x+l.y-1.5;
    if(2.*ke<=ki&&D(E,G)>.4&&D(Dd,G)>.4) a=max(a,l.x*.5+l.y-1.);
    if(ke>=2.*ki&&D(E,C)>.4&&D(B,C)>.4) a=max(a,l.x+l.y*.5-1.);
    float w=smoothstep(-.22,.22,a);
    if(w>best){ best=w; res=mix(E,D(E,F)<=D(E,Hc)?F:Hc,w); }
  }
  o=vec4(res,1.);
}`;

// 2. Blur voor zachte gloed (bloom) en subtiele randverzachting
const DS_BLUR = H3 + `
uniform sampler2D t; uniform vec2 d; uniform float th;
void main(){
  vec3 s=vec3(0); float k=0.;
  for(int i=-3;i<=3;i++){
    float w=exp(-float(i*i)/7.);
    vec3 c=texture(t,uv+d*float(i)).rgb;
    if(th>0.){ float l=dot(c,vec3(.299,.587,.114)); c*=max(0.,l-th)/(1.-th); }
    s+=c*w; k+=w;
  }
  o=vec4(s/k,1.);
}`;

// 3. HD-2D Scene: CAS-verscherping + micro-contrast + contactschaduw + rim-light + hue-safe vibrance + tooncurve
const DS_SCENE = H3 + `
uniform sampler2D base, raw, bloom, soft;
uniform vec2 OR, R; uniform float dofAmt;
float L(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
vec3 clampC(vec3 v,vec3 a,vec3 b1,vec3 b2,vec3 b3,vec3 b4){
  vec3 mn=min(a,min(min(b1,b2),min(b3,b4)))-.06, mx=max(a,max(max(b1,b2),max(b3,b4)))+.06;
  return clamp(v, max(vec3(0.),mn), min(vec3(1.),mx));
}
void main(){
  vec2 px=1./OR;
  vec3 c=texture(base,uv).rgb;
  if(c.r<.015&&c.g<.015&&c.b<.015){ o=vec4(0.,0.,0.,1.); return; }
  float dof=dofAmt*(smoothstep(.08,0.,uv.y)+smoothstep(.92,1.,uv.y));
  // CAS-verscherping (halo-vrij)
  vec3 u0=texture(base,uv+vec2(0.,-px.y)).rgb, d0=texture(base,uv+vec2(0.,px.y)).rgb;
  vec3 l0=texture(base,uv+vec2(-px.x,0.)).rgb, r0=texture(base,uv+vec2(px.x,0.)).rgb;
  vec3 avg=(u0+d0+l0+r0)*.25;
  c=clampC(c+(c-avg)*(.57*(1.-dof)), c, u0, d0, l0, r0);
  // 2-schaals luma micro-contrast (0° kleurtoon-afwijking)
  vec3 mAvg=(texture(base,uv+vec2(0.,-2.*px.y)).rgb+texture(base,uv+vec2(0.,2.*px.y)).rgb+texture(base,uv+vec2(-2.*px.x,0.)).rgb+texture(base,uv+vec2(2.*px.x,0.)).rgb)*.25;
  float lCur=L(c), lMid=L(mAvg);
  if(lCur>.02) c=min(vec3(1.), c*clamp((lCur+(lCur-lMid)*.14)/lCur, .75, 1.25));
  // Schermruimte contactschaduw (AO) + subtiel licht van linksboven
  vec2 rp=1./R; float cL=L(texture(raw,uv).rgb), dark=0.;
  vec2 offs[8]=vec2[8](vec2(-2,0),vec2(2,0),vec2(0,-2),vec2(0,2),vec2(-2,-2),vec2(2,-2),vec2(-2,2),vec2(2,2));
  for(int i=0;i<8;i++){ float nl=L(texture(raw,uv+offs[i]*rp).rgb); if(nl>.02&&cL-nl>.08) dark+=min(.35,cL-nl); }
  float ao=1.-min(.28,dark*.19);
  float lNW=L(texture(raw,uv-rp).rgb), lSE=L(texture(raw,uv+rp).rgb);
  float rim=1.+clamp((lSE-lNW)*.08,-.10,.10);
  c*=ao*rim;
  if(dof>.001) c=mix(c, texture(soft,uv).rgb, dof);
  // Hue-safe vibrance
  float l=L(c), mx=max(c.r,max(c.g,c.b)), mn=min(c.r,min(c.g,c.b)), sat=mx>0.?(mx-mn)/mx:0.;
  float vib=1.+.17*(1.-sat*.50);
  if(mn<l) vib=min(vib, l/(l-mn));
  if(mx>l) vib=min(vib, (1.-l)/(mx-l));
  c=vec3(l)+(c-vec3(l))*vib;
  // Zachte bloom op felle lichten + subtiel vignet
  c+=texture(bloom,uv).rgb*.11*(1.-c*.65);
  float dist=length(uv-.5)*1.2; c*=1.-.11*pow(dist,2.6);
  // Kleurtoon-vaste filmische tooncurve
  float peak=max(max(c.r,max(c.g,c.b)),1e-5);
  float tp=min(1., peak/(1.+max(0.,peak-.82)*.28));
  tp=tp*.88+(tp*tp*(3.-2.*tp))*.12;
  o=vec4(clamp(c*(tp/peak),0.,1.),1.);
}`;

// 4. Rand-gerichte anti-aliasing + 4px-grid trapjes-smoothing + verticale flip voor scherm
const DS_FXAA = H3 + `
uniform sampler2D t; uniform vec2 OR;
float L(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
void main(){
  vec2 u=vec2(uv.x, 1.-uv.y), px=1./OR;
  vec3 cM=texture(t,u).rgb;
  if(cM.r<.016&&cM.g<.016&&cM.b<.016){ o=vec4(0.,0.,0.,1.); return; }
  vec3 cN=texture(t,u+vec2(0.,-px.y)).rgb, cS=texture(t,u+vec2(0.,px.y)).rgb;
  vec3 cW=texture(t,u+vec2(-px.x,0.)).rgb, cE=texture(t,u+vec2(px.x,0.)).rgb;
  float lM=L(cM), lN=L(cN), lS=L(cS), lW=L(cW), lE=L(cE);
  float rng=max(lM,max(max(lN,lS),max(lW,lE)))-min(lM,min(min(lN,lS),min(lW,lE)));
  if(rng<.086){ o=vec4(cM,1.); return; }
  float gx=abs(lE-lW), gy=abs(lS-lN);
  bool dirH=gy>=gx;
  vec3 along=dirH?(cW+cE)*.5:(cN+cS)*.5;
  vec3 across=dirH?(cN+cS)*.5:(cW+cE)*.5;
  float k=clamp((rng-.086)/.353,0.,1.);
  vec3 res=mix(cM, along, .50*k);
  ivec2 ip=ivec2(floor(u*OR));
  if(ip.x%4==0||ip.x%4==3||ip.y%4==0||ip.y%4==3) res=mix(res, across, .36*k);
  o=vec4(res,1.);
}`;

function makeDsScreen(canvas, isTop) {
  const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: !!root.LOOK_TEST, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 ontbreekt');
  const prog = fs => {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h);
      if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h));
      gl.attachShader(p, h);
    }
    gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  };
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const mkTex = (w, h, lin) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    const f = lin ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return t;
  };
  const mkRt = (w, h) => {
    const t = mkTex(w, h, true), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return { t, f, w, h };
  };
  const pXbr = prog(DS_XBR), pBlur = prog(DS_BLUR), pScene = prog(DS_SCENE), pFxaa = prog(DS_FXAA);
  const OW = 1024, OH = 768;
  canvas.width = OW; canvas.height = OH;
  let rw = 512, rh = 384, raw = mkTex(rw, rh, false);
  const hi = mkRt(OW, OH), sc = mkRt(OW, OH);
  const b1 = mkRt(256, 192), b2 = mkRt(256, 192), s1 = mkRt(256, 192), s2 = mkRt(256, 192);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  const draw = (pr, dst, texs, uni) => {
    gl.useProgram(pr.p); gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.f : null);
    gl.viewport(0, 0, dst ? dst.w : OW, dst ? dst.h : OH);
    let i = 0;
    for (const k in texs) if (pr.u[k]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texs[k]); gl.uniform1i(pr.u[k], i++); }
    for (const k in uni) if (pr.u[k]) { const v = uni[k]; v.length ? gl.uniform2f(pr.u[k], v[0], v[1]) : gl.uniform1f(pr.u[k], v); }
    gl.activeTexture(gl.TEXTURE0); gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    render(bytes, w, h) {
      if (w !== rw || h !== rh) { rw = w; rh = h; gl.bindTexture(gl.TEXTURE_2D, raw); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); }
      gl.bindTexture(gl.TEXTURE_2D, raw); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      draw(pXbr, hi, { t: raw }, { R: [w, h] });
      draw(pBlur, b1, { t: raw }, { d: [2 / w, 0], th: 0.80 });
      draw(pBlur, b2, { t: b1.t }, { d: [0, 2 / h], th: 0.0 });
      if (isTop) {
        draw(pBlur, s1, { t: raw }, { d: [2 / w, 0], th: 0.0 });
        draw(pBlur, s2, { t: s1.t }, { d: [0, 2 / h], th: 0.0 });
      }
      draw(pScene, sc, { base: hi.t, raw, bloom: b2.t, soft: isTop ? s2.t : hi.t }, { OR: [OW, OH], R: [w, h], dofAmt: isTop ? 0.03 : 0.0 });
      draw(pFxaa, null, { t: sc.t }, { OR: [OW, OH] });
    },
    weg() { gl.getExtension('WEBGL_lose_context')?.loseContext(); }
  };
}

root.DsLook = function (lcd, lcd2) {
  let c1 = null, c2 = null, s1 = null, s2 = null, dood = false;
  const maak = () => {
    c1 = document.createElement('canvas'); c1.className = 'ds-gl'; c1.id = 'ds-gl1'; c1.setAttribute('aria-label', 'Bovenste spelbeeld');
    c2 = document.createElement('canvas'); c2.className = 'ds-gl ds-gl2'; c2.id = 'ds-gl2'; c2.setAttribute('aria-label', 'Onderste spelbeeld');
    lcd.after(c1); lcd2.after(c2);
    c1.style.width = lcd.style.width; c1.style.height = lcd.style.height;
    c2.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    s1 = makeDsScreen(c1, true); s2 = makeDsScreen(c2, false);
    lcd.hidden = true;
    const onLost = e => { e.preventDefault(); dood = true; lcd.hidden = false; c1.hidden = c2.hidden = true; };
    c1.addEventListener('webglcontextlost', onLost); c2.addEventListener('webglcontextlost', onLost);
  };
  return {
    teken(fb, w, h) {
      if (dood) return false;
      try {
        if (!s1) maak();
        const halfH = h >> 1, halfBytes = w * halfH * 4;
        s1.render(fb.subarray(0, halfBytes), w, halfH);
        s2.render(fb.subarray(halfBytes, halfBytes * 2), w, halfH);
        return true;
      } catch (e) { console.warn('DS moderne look uit:', e); dood = true; lcd.hidden = false; if (c1) c1.hidden = true; if (c2) c2.hidden = true; return false; }
    },
    maat(w, h) { if (c1) { c1.style.width = w; c1.style.height = h; } },
    stop() { lcd.hidden = false; c1?.remove(); c2?.remove(); s1?.weg(); s2?.weg(); s1 = s2 = c1 = c2 = null; dood = true; }
  };
};
})(window);
