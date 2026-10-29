import sys, numpy as np, librosa, matplotlib
matplotlib.use("Agg"); import matplotlib.pyplot as plt
path, out = sys.argv[1], sys.argv[2]
y, sr = librosa.load(path, sr=22050, mono=True)
hop = 512
tempo, beats = librosa.beat.beat_track(y=y, sr=sr, hop_length=hop)
bt = librosa.frames_to_time(beats, sr=sr, hop_length=hop)
yh = librosa.effects.harmonic(y)
chroma = librosa.feature.chroma_cqt(y=yh, sr=sr, hop_length=hop)
rms = librosa.feature.rms(y=y, hop_length=hop)[0]
t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=hop)
names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
# key (Krumhansl)
maj=np.array([6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88]); mnr=np.array([6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17])
prof = chroma.mean(1); sc=[]
for k in range(12):
    sc.append((np.corrcoef(prof,np.roll(maj,k))[0,1],names[k]+' major')); sc.append((np.corrcoef(prof,np.roll(mnr,k))[0,1],names[k]+' minor'))
sc.sort(reverse=True)
print("tempo", np.round(tempo,1), "beats", len(bt), "median IBI", np.round(np.median(np.diff(bt)),3))
print("key candidates", [(n, round(c,2)) for c,n in sc[:3]])
print("chroma mean", dict(zip(names, np.round(prof/prof.max(),2))))
# beat-synced chroma: how often dominant set changes
bs = librosa.util.sync(chroma, beats, aggregate=np.median)
top = [tuple(sorted(np.argsort(c)[-3:])) for c in bs.T]
changes = sum(1 for a,b in zip(top,top[1:]) if a!=b)
print("beat-level top3 pitch-class changes:", changes, "of", len(top)-1)
# energy per 10 s
for s in range(0, int(t[-1]), 10):
    m=(t>=s)&(t<s+10); print(f"{s:3d}-{s+10:3d}s rms_db {20*np.log10(rms[m].mean()+1e-9):6.1f}  top {''.join(names[i]+' ' for i in np.argsort(chroma[:,m].mean(1))[-3:][::-1])}")
fig,ax=plt.subplots(2,1,figsize=(16,7),sharex=True,gridspec_kw={'height_ratios':[3,1]})
librosa.display.specshow(chroma,sr=sr,hop_length=hop,x_axis='time',y_axis='chroma',ax=ax[0],cmap='magma')
ax[0].set_title('Chroma (harmonic part of mix) — Stop This Flame')
ax[1].plot(t,20*np.log10(rms+1e-9),lw=.6); ax[1].set_ylabel('RMS dB'); ax[1].set_ylim(-45,0)
for a in ax: a.set_xticks(np.arange(0,t[-1],10))
plt.tight_layout(); plt.savefig(out,dpi=110)
