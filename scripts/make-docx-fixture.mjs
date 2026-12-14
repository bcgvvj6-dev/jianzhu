// 生成 DOCX 夹具（不依赖 python-docx / Word）：最小 OOXML 包，含 Heading 1–3 样式。
// 用法：node scripts/make-docx-fixture.mjs
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import JSZip from 'jszip';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'fixtures');

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:qFormat/>
  </w:style>
</w:styles>`;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const para = (text, style) => {
  const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
};

function documentXml(blocks) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
${blocks.join('\n')}
  </w:body>
</w:document>`;
}

async function writeDocx(name, blocks) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', RELS);
  zip.file('word/document.xml', documentXml(blocks));
  zip.file('word/_rels/document.xml.rels', DOC_RELS);
  zip.file('word/styles.xml', STYLES);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await writeFile(join(outDir, name), buf);
  console.log('wrote', name, buf.length, 'bytes');
}

const headingDoc = [
  para('卷一 释诂', 'Heading1'),
  para('训诂者，通古今之异言也。盖时有古今，地有南北，字有更革，音有转移，亦势所必至。'),
  para('第一节 释诂上', 'Heading2'),
  para('初、哉、首、基、肇、祖、元、胎、俶、落、权舆，始也。'),
  para('此皆古人语异而同训为始者，读者当以声求之，不以文泥之。'),
  para('一、训释之例', 'Heading3'),
  para('凡训释之例，有以今语释古语者，有以雅言释方言者，有以共名释别名者。'),
  para('第二节 释诂下', 'Heading2'),
  para('林、烝、天、帝、皇、王、后、辟、公、侯，君也。'),
  para('君之义广，故天子诸侯皆得称君，此共名之别也。'),
];

const regexDoc = [
  para('第一篇 绪论'),
  para('本书所论，以训诂之学为限，不涉音韵、文字之全。'),
  para('第二篇 训诂的方法'),
  para('一曰互训，二曰推原，三曰义界，三者相须为用。'),
  para('第三篇 结语'),
  para('学有本末，事有终始，知所先后，则近道矣。'),
];

await writeDocx('fixture-D-headings.docx', headingDoc);
await writeDocx('fixture-E-regex.docx', regexDoc);
