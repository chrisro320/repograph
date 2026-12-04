import { ArrowLeft, ArrowRight, ArrowUpRight, AudioLines, Box, FileText } from 'lucide-react';
import type { UnitDetail, UnitType } from '@contract';
import { useRead } from '../../api/hooks';
import { Empty, Loading, PageHeading, StatusDot, Tag } from '../../design/ui';
import { href } from '../../routes';
import { DocumentRows } from '../../shared/DocumentRows';
import { bytes, fullDate, kinds, number, shortDate } from '../../shared/format';
import { ModelThumbnail } from '../../shared/ModelThumbnail';
import { ContactImage } from '../../shared/previews';
import { Failure } from '../../shared/ui';
import './units.css';

function UnitTitle({ title }: { title: string }) {
  // Keep short clauses together where they fit; larger clauses can still wrap inside the card.
  return title.split(/(?<=[：，、；。！？])|(?=[（(])/u).map((clause, i) => <span key={i}>{clause}</span>);
}

export function Directory({ type }: { type: UnitType }) {
  const groups = type.groups.filter(group => group.units.length > 0);
  if (!groups.length) return <Empty title="尚無單元">專案索引目前沒有符合此單元類型的資料夾。</Empty>;
  return <div className="unit-directory">{groups.map(group => <section key={group.id} data-count={group.units.length} aria-label={group.label}>
    <header className="unit-section-heading"><h2>{group.label}</h2><small>{number.format(group.units.length)} 組</small></header>
    <ul className="atlas-cards unit-cards">{group.units.map(unit => {
      const status = unit.status_label ?? (unit.status !== group.id ? unit.status : null);
      return <li key={unit.id}><a className="atlas-card atlas-card-body" href={href('units', { type: type.id, id: unit.id })}>
        <div className="unit-card-top"><h3><UnitTitle title={unit.title} /></h3><ArrowRight size={15} aria-hidden="true" /></div>
        {status && status !== group.label && <StatusDot tone="warm" label={status} />}
        <div className="atlas-card-meta"><span>文件 {number.format(unit.docs)} · 媒體 {number.format(unit.media)}</span>
          <time dateTime={unit.mtime} title={fullDate.format(new Date(unit.mtime))}>更新 {shortDate.format(new Date(unit.mtime))}</time></div>
      </a></li>;
    })}</ul>
  </section>)}</div>;
}

function Members({ unit, type }: { unit: UnitDetail; type: UnitType }) {
  const group = type.groups.find(item => item.id === unit.group);
  const status = unit.status_label ?? unit.status ?? '未設定狀態';
  const manifestView = unit.docs.some(doc => doc.path === unit.manifest) ? 'docs' : 'tree';
  return <>
    <div className="unit-facts"><Tag className="tag-square unit-status">{status}</Tag>
      {group && group.label !== status && <span>分組：{group.label}</span>}
      <span>{number.format(unit.files)} 個檔案 · {bytes(unit.bytes)}</span><time dateTime={unit.mtime}>更新 {fullDate.format(new Date(unit.mtime))}</time></div>
    <a className="unit-manifest" href={href(manifestView, { path: unit.manifest })}><FileText size={18} aria-hidden="true" /><span><strong>開啟單元主檔</strong><code>{unit.manifest}</code></span><ArrowUpRight size={16} aria-hidden="true" /></a>
    <div className="unit-members">
      {unit.docs.length > 0 && <section aria-label="單元文件"><header className="unit-section-heading"><h2>文件</h2><small>{number.format(unit.docs.length)} 份</small></header>
        <DocumentRows docs={unit.docs} /></section>}
      {unit.media.length > 0 && <section aria-label="單元媒體"><header className="unit-section-heading"><h2>媒體</h2><small>{number.format(unit.media.length)} 件</small></header>
        <ul className="unit-media">{unit.media.map(asset => <li key={asset.path}><a href={href('assets', { path: asset.path })} title={asset.path}>
          <div className="unit-thumbnail">{asset.kind === 'image' || asset.kind === 'video' ? <ContactImage path={asset.path} kind={asset.kind} mtime={asset.mtime} />
            : asset.kind === 'model' ? <ModelThumbnail path={asset.path} mtime={asset.mtime} size={asset.size} fallback={<Box size={28} aria-hidden="true" />} />
              : <AudioLines size={28} aria-hidden="true" />}</div>
          <strong>{asset.name}</strong><small>{kinds[asset.kind]} · {bytes(asset.size)}</small></a></li>)}</ul></section>}
      {unit.other.length > 0 && <section aria-label="單元其他檔案"><header className="unit-section-heading"><h2>其他檔案</h2><small>{number.format(unit.other.length)} 件</small></header>
        <ul className="unit-files">{unit.other.map(file => <li key={file.path}><a href={href('tree', { path: file.path })}>
          <code>{file.path}</code><small>{bytes(file.size)}</small><ArrowRight size={14} aria-hidden="true" /></a></li>)}</ul></section>}
      {!unit.docs.length && !unit.media.length && !unit.other.length && <Empty title="這個單元尚未收錄檔案" />}
    </div>
  </>;
}

export default function Units({ params, index }: { params: URLSearchParams; index: string }) {
  const typeId = params.get('type');
  const id = params.get('id');
  const list = useRead('units', []);
  const detail = useRead('unit', typeId && id ? [typeId, id] : null);
  const types = list.resource.state === 'ready' ? list.resource.data.types : null;
  const type = types?.find(item => item.id === typeId);
  const unit = detail.resource.state === 'ready' ? detail.resource.data : null;
  return <section className="work-main units-page">
    {id && type && <a className="unit-back" href={href('units', { type: type.id })}><ArrowLeft size={15} aria-hidden="true" />{type.label}目錄</a>}
    <PageHeading index={index} name={id && type ? type.label : '單元目錄'} title={unit ? <UnitTitle title={unit.title} /> : id && type ? id : type?.label ?? '專案單元'} />
    {list.resource.state === 'error' ? <Failure error={list.resource.error} retry={list.retry} /> : !types ? <Loading>讀取單元目錄…</Loading>
      : !type ? <><Empty title={typeId ? '找不到這個單元類型' : types.length ? '請選擇單元類型' : '尚未設定單元類型'} />
        {types.length > 0 && <nav className="unit-types" aria-label="單元類型">{types.map(item => <a key={item.id} href={href('units', { type: item.id })}>{item.label}<ArrowRight size={14} aria-hidden="true" /></a>)}</nav>}</>
      : !id ? <Directory type={type} /> : detail.resource.state === 'error' ? <Failure error={detail.resource.error} retry={detail.retry} />
      : unit ? <Members unit={unit} type={type} /> : <Loading>讀取單元檔案…</Loading>}
  </section>;
}
