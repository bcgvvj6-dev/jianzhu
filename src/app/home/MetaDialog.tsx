/**
 * 书籍信息：书名/作者/出版/ISBN/分类。
 * 只改库里的记录，不动源文件（铁律）。书架右键与阅读器顶栏「编辑」共用这一个对话框：
 * 标题识别错了（文件名起的名、扫描本乱码）就地改，不必退回书架。
 */
import { useState } from 'react';
import { categoriesOf, formatCategories, parseCategories } from '../../core/categories';
import type { DocumentMetaPatch, DocumentRecord } from '../../platform';

interface Props {
  doc: DocumentRecord;
  /** 已有分类，供 datalist 复用，避免「先秦」与「先秦 」并存 */
  categories?: readonly string[];
  onSave: (patch: DocumentMetaPatch) => void;
  onClose: () => void;
}

export function MetaDialog({ doc, categories = [], onSave, onClose }: Props) {
  const [title, setTitle] = useState(doc.title);
  const [author, setAuthor] = useState(doc.author);
  const [publisher, setPublisher] = useState(doc.publisher);
  const [isbn, setIsbn] = useState(doc.isbn);
  // 多分类（B-037）：一格输入用顿号分隔，不必先建分类实体
  const [category, setCategory] = useState(formatCategories(categoriesOf(doc)));

  const submit = () => {
    const list = parseCategories(category);
    onSave({ title, author, publisher, isbn, category: list[0] ?? '', categories: list });
    onClose();
  };

  return (
    <div className="meta-dialog" role="dialog" aria-label="书籍信息">
      <div className="meta-dialog__box">
        <header className="meta-dialog__bar">
          <span className="meta-dialog__title">书籍信息</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>关闭</button>
        </header>

        <div className="meta-dialog__body">
          <label className="meta-dialog__field">
            <span>书名</span>
            <input
              className="input"
              type="text"
              value={title}
              autoFocus
              placeholder="标题识别错了就在这里改"
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
            />
          </label>
          <label className="meta-dialog__field">
            <span>作者</span>
            <input className="input" type="text" value={author} onChange={(e) => setAuthor(e.target.value)} />
          </label>
          <label className="meta-dialog__field">
            <span>出版</span>
            <input className="input" type="text" value={publisher} onChange={(e) => setPublisher(e.target.value)} />
          </label>
          <label className="meta-dialog__field">
            <span>ISBN</span>
            <input className="input" type="text" value={isbn} onChange={(e) => setIsbn(e.target.value)} />
          </label>
          <label className="meta-dialog__field">
            <span>分类</span>
            <input
              className="input"
              type="text"
              list="meta-dialog-categories"
              value={category}
              placeholder="如：经部、待读（多个分类用顿号分隔）"
              onChange={(e) => setCategory(e.target.value)}
            />
          </label>
          <datalist id="meta-dialog-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <p className="meta-dialog__note">
            分类是给书架的标签，一本书可以有多个（用「、」分隔，第一个作为封面角标）；留空即「未分类」，可在书架顶部筛选。
          </p>
        </div>

        <footer className="meta-dialog__foot">
          <span className="meta-dialog__hint">{doc.format === 'pdf' ? 'PDF' : 'DOCX'} · 源文件只读</span>
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="button" className="btn btn--primary" onClick={submit}>保存</button>
        </footer>
      </div>
    </div>
  );
}
