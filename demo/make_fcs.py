import numpy as np, struct, sys
rng=np.random.default_rng(1)
n=50000
names=["FSC-A","SSC-A","CD3","CD4","CD8","CD19","CD14","Live"]
def pop(k,c): return rng.normal(c,[8e3,6e3,0.4,0.4,0.4,0.4,0.4,0.3][:len(c)],(k,len(c)))
fs=lambda k,a,b:np.c_[rng.normal(a,9e3,k),rng.normal(b,7e3,k)]
def mk(k,fsc,ssc,hi):
    d=np.c_[fs(k,fsc,ssc)]
    ch=np.full((k,6),1.0)+rng.normal(0,.25,(k,6))
    for i in hi: ch[:,i]+=rng.normal(2.6,.35,k)
    return np.c_[d,10**ch]
parts=[mk(18000,95000,45000,[0,1]),mk(9000,95000,45000,[0,2]),mk(7000,100000,50000,[3]),mk(6000,120000,90000,[4]),mk(5000,160000,150000,[]),mk(5000,60000,25000,[])]
X=np.vstack(parts)[:n].astype("<f4"); rng.shuffle(X)
X[:,[0,1]]=np.clip(X[:,[0,1]],0,262143)
X=np.c_[X,10**(rng.normal(3.0,.3,len(X)))].astype("<f4")
kw={"$BEGINANALYSIS":"0","$ENDANALYSIS":"0","$BEGINSTEXT":"0","$ENDSTEXT":"0","$BYTEORD":"1,2,3,4","$DATATYPE":"F","$MODE":"L","$NEXTDATA":"0","$PAR":str(len(names)),"$TOT":str(len(X)),"$CYT":"Synthetic","$FIL":"demo_pbmc.fcs"}
for i,nm in enumerate(names,1): kw.update({f"$P{i}N":nm,f"$P{i}S":nm,f"$P{i}B":"32",f"$P{i}E":"0,0",f"$P{i}R":"262144"})
def text(b,e): 
    k=dict(kw,**{"$BEGINDATA":str(b),"$ENDDATA":str(e)})
    return "/"+"/".join(f"{a}/{v}" for a,v in k.items())+"/"
data=X.tobytes()
b=256; 
for _ in range(3):
    t=text(str(b).rjust(10),str(b+len(data)-1).rjust(10)).encode(); b=58+len(t); b=(b+7)//8*8 if False else b
t=text(str(b).rjust(10),str(b+len(data)-1).rjust(10)).encode()
hdr=("FCS3.1    "+f"{58:>8}{57+len(t):>8}{b:>8}{b+len(data)-1:>8}{0:>8}{0:>8}").encode()
open(sys.argv[1],"wb").write(hdr+t+data)
