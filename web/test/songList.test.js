// Song rows of the library (ui/songList.js): the analysed songs' tags and instruments line.
import { describe, expect, it } from 'vitest';
import { songRows } from '../src/ui/songList.js';

describe('song rows', () => {
  const song = { key: 'netease:7', title: 'A <b>song</b>', artist: 'X', colors: ['#111', '#222'], duration: 200, badges: ['NetEase', 'Lite', 'stems'], detail: 'vocals · drums · bass · piano · guitar' };

  it('shows the tags and the instruments of an analysed song, escaped', () => {
    const html = songRows([song], 'netease:7');
    for (const t of ['<span>NetEase</span>', '<span>Lite</span>', '<span>stems</span>', 'vocals · drums · bass · piano · guitar', 'is-current', 'A &lt;b&gt;song&lt;/b&gt;']) expect(html).toContain(t);
    expect(html).not.toContain('<b>song</b>');
  });

  it('leaves them out for a song without them', () => {
    const html = songRows([{ ...song, badges: undefined, detail: undefined }], 'other');
    expect(html).not.toContain('sw-detail');
    expect(html).not.toContain('is-current');
  });
});
