// Media keys and the system's "Now Playing" (macOS Control Center, Windows media controls) through the
// Media Session API: the song's title, artist, album and cover, play / pause / previous / next / seek, and
// the position.
// The music plays through Web Audio, and Chromium only routes media keys and Now Playing to a page that
// plays a media element. So a silent <audio> (a generated WAV of zeros, looping) plays and pauses along
// with the song. Its samples are zero, so nothing is heard and the audio path of the music (and the
// garden's clock, SongPlayer.js) is unchanged.

function silentWav(seconds = 1, rate = 8000) {
  const n = seconds * rate;
  const b = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  b.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVEfmt ');
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, rate, true);
  b.setUint32(28, rate * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  str(36, 'data');
  b.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' }));
}

export class MediaKeys {
  // actions: { play, pause, previous, next, seek(t), seekBy(dt) }
  constructor(actions) {
    this.ms = navigator.mediaSession;
    this.audio = document.createElement('audio');
    this.audio.src = silentWav();
    this.audio.loop = true;
    this.audio.preload = 'auto';
    const on = (name, fn) => this.ms.setActionHandler(name, fn);
    on('play', () => actions.play());
    on('pause', () => actions.pause());
    on('previoustrack', () => actions.previous());
    on('nexttrack', () => actions.next());
    on('seekto', (d) => actions.seek(d.seekTime));
    on('seekbackward', (d) => actions.seekBy(-(d.seekOffset || 10)));
    on('seekforward', (d) => actions.seekBy(d.seekOffset || 10));
  }

  // song: { title, artist, album, cover }
  setSong(song) {
    this.ms.metadata = new MediaMetadata({
      title: song.title ?? '',
      artist: song.artist ?? '',
      album: song.album ?? '',
      artwork: song.cover ? [{ src: `${song.cover}?param=512y512`, sizes: '512x512' }] : [],
    });
  }

  setPlaying(playing) {
    if (playing) this.audio.play().catch(() => {});
    else this.audio.pause();
    this.ms.playbackState = playing ? 'playing' : 'paused';
  }

  setPosition(position, duration) {
    this.ms.setPositionState({ duration, playbackRate: 1, position: Math.min(Math.max(0, position), duration) });
  }
}
