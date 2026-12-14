import { describe, expect, it } from 'vitest';
import { childNames, nameOfHref, packSeqOf, parsePropfind } from './webdavXml';

const MULTISTATUS = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/state/changes/</D:href>
    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/state/changes/dev-a/</D:href>
    <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/state/changes/%E4%B8%AD%E6%96%87/</D:href>
  </D:response>
</D:multistatus>`;

describe('PROPFIND 解析', () => {
  it('取出全部 href（含目录自身）', () => {
    const entries = parsePropfind(MULTISTATUS);
    expect(entries).toHaveLength(3);
    expect(entries[1]).toMatchObject({ name: 'dev-a', isDir: true });
  });

  it('末尾斜杠判定为目录', () => {
    const entries = parsePropfind(MULTISTATUS);
    expect(entries[0]?.isDir).toBe(true);
    expect(parsePropfind('<d:href>/a/b.json</d:href>')[0]?.isDir).toBe(false);
  });

  it('百分号编码的名字被解码', () => {
    expect(parsePropfind(MULTISTATUS)[2]?.name).toBe('中文');
  });

  it('无前缀与 lp1 前缀都能认', () => {
    const xml = '<multistatus><response><href>/x/a.json</href></response></multistatus>';
    expect(parsePropfind(xml)[0]?.name).toBe('a.json');
    const lp = '<lp1:multistatus><lp1:response><lp1:href>/x/b.json</lp1:href></lp1:response></lp1:multistatus>';
    expect(parsePropfind(lp)[0]?.name).toBe('b.json');
  });

  it('XML 实体被还原', () => {
    expect(nameOfHref('/x/a&amp;b.json')).toBe('a&b.json');
  });

  it('跨层路径与空名字不进子项', () => {
    const entries = parsePropfind('/dav/state/changes/ </x>'.replace('</x>', MULTISTATUS));
    expect(childNames(entries, 'changes').map((e) => e.name)).toEqual(['dev-a', '中文']);
  });

  it('解析不出任何 href 时返回空数组，不抛错', () => {
    expect(parsePropfind('')).toEqual([]);
    expect(parsePropfind('<html>404</html>')).toEqual([]);
  });

  it('包序号：只认 12 位以内的纯数字 .json', () => {
    expect(packSeqOf('000000000012.json')).toBe(12);
    expect(packSeqOf('12.json')).toBe(12);
    expect(packSeqOf('manifest.json')).toBeNull();
    expect(packSeqOf('12.json.bak')).toBeNull();
  });
});
