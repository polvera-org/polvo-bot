# finds the concentric edge loops of the mouth on the quad mesh; expects build2 state (body quads, V, BV)
import numpy as np
from collections import defaultdict
def lip_loops(body, BVmap_inv, BV, starts):
    # body: quads in sub-mesh indexing
    nb=defaultdict(set); vq=defaultdict(list)
    for qi,q in enumerate(body):
        for k in range(4):
            a,b=q[k],q[(k+1)%4]; nb[a].add(b); nb[b].add(a); vq[a].append(qi)
    def share(a,b,c):  # do edges (a,b) and (b,c) share a quad?
        return any(a in body[q] and c in body[q] for q in vq[b])
    out={}
    for s in starts:
        side=[n for n in nb[s] if abs(BV[n,0])>0.01 and BV[n,2]>BV[s,2]-0.25]
        loop=[s]
        for first in side[:1]:
            p,v=s,first
            while v!=s and len(loop)<200:
                loop.append(v)
                if len(nb[v])!=4: break
                nx=[n for n in nb[v] if n!=p and not share(p,v,n)]
                if len(nx)!=1: break
                p,v=v,nx[0]
        out[s]=loop
    return out
