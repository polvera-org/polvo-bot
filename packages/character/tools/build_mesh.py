import sys, os, re, glob, base64, json; sys.path.insert(0,'.')
import numpy as np
from lips import lip_loops
V=[];g=None;grp={}
for l in open('models/base.obj'):
    if l.startswith('v '): V.append(list(map(float,l.split()[1:4])))
    elif l.startswith('g '): g=l.split()[1]
    elif l.startswith('f '): grp.setdefault(g,[]).append([int(p.split('/')[0])-1 for p in l.split()[1:]])
V0=np.array(V); NV=len(V0)
def load(path):
    idx=[];d=[]
    for l in open(path):
        if l[0] in '#\n': continue
        a=l.split(); idx.append(int(a[0])); d.append([float(a[1]),float(a[2]),float(a[3])])
    D=np.zeros((NV,3)); D[idx]=d; return D
# ---- sliders from the target folders ----
PAIRS=[('decr','incr'),('down','up'),('in','out'),('backward','forward'),('concave','convex'),('compress','uncompress')]
GROUPS=[('head','Head'),('forehead','Forehead'),('eyebrows','Brow bone'),('eyes','Eyes'),('nose','Nose'),('mouth','Mouth'),('cheek','Cheeks'),('chin','Chin and jaw'),('ears','Ears'),('neck','Neck')]
WORDS={'scale-horiz':'width','scale-vert':'height','scale-depth':'depth','trans':'position','rot':'rotation','ext':'edge','invertedtriangular':'inverted triangle','septumangle':'septum angle'}
sl={}
for folder,gname in GROUPS:
    for p in sorted(glob.glob(f'models/all/{folder}/*.target')):
        n=os.path.basename(p)[:-7]; sym=re.sub(r'^[lr]-','',n)
        side=None; stem=sym
        for a,b in PAIRS:
            if sym.endswith('-'+a): side,stem,ends='neg',sym[:-len(a)-1],(a,b)
            if sym.endswith('-'+b): side,stem,ends='pos',sym[:-len(b)-1],(a,b)
        if side is None: side,ends='pos',None
        # a few stems carry two different pairs (trans-in/out, trans-down/up...): keep them apart
        key=f'{folder}/{stem}' + (f':{ends[1]}' if ends and ends not in (('decr','incr'),) else '')
        s=sl.setdefault(key,dict(key=key,group=gname,stem=stem,ends=ends,neg=None,pos=None,names=[]))
        D=load(p); s[side]=D if s[side] is None else s[side]+D; s['names'].append((n,side))
def label(s):
    t=re.sub(r'^(head|forehead|eyebrows|eye|nose|mouth|cheek|chin|ear|neck)-','',s['stem'])
    for k,v in WORDS.items(): t=t.replace(k,v)
    t=t.replace('-',' ')
    if s['ends'] and s['ends']!=('decr','incr'): t+=f" ({s['ends'][0]} / {s['ends'][1]})"
    return t[0].upper()+t[1:]
# ---- defaults: the character as it stands ----
W={'nose-scale-horiz-decr':0.5,'nose-volume-decr':0.4,'nose-point-up':0.3,'nose-width2-decr':0.4,'nose-width3-decr':0.4,
 'mouth-upperlip-volume-incr':0.55,'mouth-lowerlip-volume-incr':0.55,'head-oval':0.4,'head-fat-decr':0.25,'head-invertedtriangular':0.3,'head-age-decr':0.3,
 'l-eye-scale-incr':0.2,'l-eye-height2-decr':0.9,'l-eye-height1-decr':0.45,'l-eye-height3-decr':0.45,'l-eye-trans-in':0.5,
 'chin-bones-decr':0.3,'l-ear-trans-up':0.7,'l-cheek-bones-incr':0.15,'l-cheek-volume-decr':0.15,
 'neck-scale-vert-incr':0.7,'neck-scale-horiz-decr':0.5,'chin-width-decr':0.65}
for s in sl.values():
    s['def']=0.0
    for n,side in s['names']:
        if n in W: s['def']=W[n]*(1 if side=='pos' else -1)
used={n for s in sl.values() for n,_ in s['names']}; print('unmatched defaults',[k for k in W if k not in used])
MAC={'slim':load('models/macro/universal-female-young-averagemuscle-minweight.target'),'african':load('models/macro/african-female-young.target'),
     'caucasian':load('models/macro/caucasian-female-young.target'),'asian':load('models/all/macrodetails/asian-female-young.target')}
def morph():
    P=V0+MAC['slim']+0.55*MAC['african']+0.45*MAC['caucasian']
    for s in sl.values():
        if s['def']>0: P=P+s['def']*s['pos']
        if s['def']<0: P=P-s['def']*s['neg']
    return P
P=morph()
quads=lambda k: np.array(grp[k]); tri=lambda q: np.vstack([q[:,[0,1,2]],q[:,[0,2,3]]])
body=quads('body'); body=body[(P[body][:,:,1]>5.3).all(1)]
hv=np.unique(body); hv=hv[P[hv,1]>6.3]; nose=hv[np.argmax(P[hv,2])]; top=P[hv,1].max()
S=2.87/(top-P[nose,1]); OFF=np.array([0,1.1-P[nose,1]*S,2.5-P[nose,2]*S]); Pn=P*S+OFF
# lips: concentric loops (ids are in the old sub-mesh numbering; translate through its vertex list)
ub=np.unique(tri(body)); starts=[int(ub[i]) for i in (493,468,509,467,466,455,362,1827)]
L=lip_loops(body,None,Pn,starts); lip=np.zeros(NV)
for s_ in starts[:5]: lip[L[s_]]=1.0
lip[L[starts[5]]]=0.82; lip[L[starts[6]]]=0.45; lip[L[starts[7]]]=0.12
print('lip loop sizes',[len(L[s_]) for s_ in starts])
bodyk=body[(Pn[body][:,:,1]>-2.0).all(1)]
eyeq=np.vstack([quads('helper-l-eye'),quads('helper-r-eye')]); lashq=np.vstack([quads('helper-l-eyelashes-2'),quads('helper-r-eyelashes-2')])
def polys(k):
    t=[]
    for f in grp[k]:
        for j in range(1,len(f)-1): t.append([f[0],f[j],f[j+1]])
    return np.array(t)
teeth=np.vstack([polys('helper-upper-teeth'),polys('helper-lower-teeth')]); tongue=polys('helper-tongue')
F=np.vstack([tri(bodyk),tri(eyeq),tri(lashq),teeth,tongue]); U=np.unique(F); inv=-np.ones(NV,int); inv[U]=np.arange(len(U)); F=inv[F]
mat=np.zeros(NV,int); mat[np.unique(eyeq)]=128; mat[np.unique(lashq)]=192; mat[np.unique(teeth)]=104; mat[np.unique(tongue)]=80
# mouth cavity: skin that sits behind the lips, around the teeth
tv=np.unique(teeth); lo=Pn[tv].min(0); hi=Pn[tv].max(0); bu=np.unique(bodyk)
from collections import defaultdict, deque
nbr=defaultdict(set)
for q in bodyk:
    for k_ in range(4): nbr[q[k_]].add(q[(k_+1)%4]); nbr[q[(k_+1)%4]].add(q[k_])
wall=set(int(v) for s_ in starts for v in L[s_]); seen=set(wall); dq=deque([int(nose)]); seen.add(int(nose))
while dq:
    v=dq.popleft()
    for n_ in nbr[v]:
        if n_ not in seen: seen.add(int(n_)); dq.append(int(n_))
cav=np.array([v for v in bu if int(v) not in seen])
mat[cav]=40; print('cavity verts',len(cav),'teeth box',lo.round(2),hi.round(2))
iris=np.zeros(NV)
for q in (quads('helper-l-eye'),quads('helper-r-eye')):
    u=np.unique(q); c=Pn[u].mean(0); r=np.linalg.norm(Pn[u]-c,axis=1).mean(); iris[u]=np.clip((Pn[u,2]-c[2])/r,0,1)
iris[np.unique(lashq)]=1
earD=np.linalg.norm(load('models/all/ears/l-ear-trans-up.target')+load('models/all/ears/r-ear-trans-up.target'),axis=1); ear=earD/earD.max()
# expressions: average of the two sets the character is built from
def ex(*names):
    D=0
    for n in names: D=D+0.55*load(f'models/expr/african/{n}.target')+0.45*load(f'models/expr/caucasian/{n}.target')
    return D
EXPR=dict(blinkL=ex('eye-left-closure'),blinkR=ex('eye-right-closure'),wide=ex('eye-left-opened-up','eye-right-opened-up'),slit=ex('eye-left-slit','eye-right-slit'),
 browDownL=ex('eyebrows-left-down'),browDownR=ex('eyebrows-right-down'),browUpL=ex('eyebrows-left-up'),browUpR=ex('eyebrows-right-up'),
 browInL=ex('eyebrows-left-inner-up'),browInR=ex('eyebrows-right-inner-up'),
 open=ex('mouth-open'),part=ex('mouth-parling'),partLater=ex('mouth-part-later'),protrude=ex('mouth-protusion'),purse=ex('mouth-pursing'),
 retract=ex('mouth-retraction'),smile=ex('mouth-corner-puller'),compress=ex('mouth-compression'),raise_=ex('mouth-elevation'),lower=ex('mouth-depression'),
 evert=ex('mouth-eversion'),upRetract=ex('mouth-upward-retraction'),nostril=ex('nose-left-dilatation','nose-right-dilatation'))
def jc(k): return (P[np.unique(np.array(grp[k]))].mean(0)*S+OFF).round(3).tolist()
JOINTS={k:jc('joint-'+k) for k in ('neck','head','jaw','l-eye','r-eye')}
fr=bu[(np.abs(Pn[bu,0])<0.3)&(Pn[bu,2]>0.8)]; print('joints',JOINTS,'chin y',Pn[fr,1].min().round(2),'lip z',Pn[np.where(lip>0.9)[0],2].max().round(2))
b64=lambda a: base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()
SC=16.5
def pack(D):
    if D is None: return None
    d=D[U]*S; m=np.abs(d).max(1)>2e-4; i=np.where(m)[0]
    if len(i)==0: return None
    sc=float(np.abs(d[i]).max()/32767); return dict(s=sc,i=b64(i.astype('<u2')),d=b64(np.round(d[i]/sc).astype('<i2')),n=int(len(i)))
base=(V0*S+OFF)[U]
out=dict(scale=SC,n=int(len(U)),pos=b64(np.clip(np.round(base/SC*32767),-32767,32767).astype('<i2')),idx=b64(F.astype('<u2')),
 mat=b64(mat[U].astype('u1')),iris=b64(np.round(iris[U]*255).astype('u1')),lip=b64(np.round(lip[U]*255).astype('u1')),ear=b64(np.round(ear[U]*255).astype('u1')),
 macros={k:pack(v) for k,v in MAC.items()},expr={k.rstrip('_'):pack(v) for k,v in EXPR.items()},joints=JOINTS,sliders=[])
tot=0
for s in sl.values():
    a,b=pack(s['neg']),pack(s['pos'])
    if not a and not b: continue
    tot+=(a['n'] if a else 0)+(b['n'] if b else 0)
    out['sliders'].append(dict(key=s['key'],group=s['group'],label=label(s),neg=a,pos=b,**{'def':round(s['def'],3)}))
OV={'eyes/eye-height1':'Opening, inner','eyes/eye-height2':'Opening, middle (squint / wide)','eyes/eye-height3':'Opening, outer','eyes/eye-trans:out':'Spacing (closer / apart)','eyes/eye-scale':'Size (smaller / larger)',
 'eyes/eye-corner1:up':'Inner corner (down / up)','eyes/eye-corner2:up':'Outer corner (down / up)','ears/ear-scale':'Size (smaller / larger)','head/head-fat':'Fullness (lean / full)','head/head-age':'Age (younger / older)',
 'ears/ear-trans:up':'Height on head (down / up)','mouth/mouth-upperlip-volume':'Upper lip fullness','mouth/mouth-lowerlip-volume':'Lower lip fullness','cheek/cheek-bones':'Cheekbones','chin/chin-width':'Chin width','neck/neck-scale-vert':'Length','nose/nose-scale-horiz':'Width (overall)'}
for s_ in out['sliders']:
    if s_['key'] in OV: s_['label']=OV[s_['key']]
print('overrides missed',[k_ for k_ in OV if k_ not in {s_['key'] for s_ in out['sliders']}])
json.dump(out,open('../assets/dither-mesh.json','w'),separators=(',',':'))
print('verts',len(U),'tris',len(F),'sliders',len(out['sliders']),'entries',tot,'bytes',os.path.getsize('../assets/dither-mesh.json'))
