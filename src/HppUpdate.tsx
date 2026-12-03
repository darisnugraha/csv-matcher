import { useEffect, useMemo, useRef, useState } from 'react'
import type { Candidate, CsvInfo, JsonInfo, MatchRow } from './engine'

type WorkerMessage = { type: string; payload?: any }
type HppMapping = { targetIndex: number; brandIndex: number | null; variantIndex: number | null; identifierIndex: number | null; jsonNameField: string; costIndex: number; hppField: string }
type HppExport = { jsonContent: string; fileName: string; report: string; reportName: string; updatedReview: string; updatedReviewName: string; updatedReviewCount: number; skippedData: string; skippedDataName: string; skippedDataCount: number; summary: { updated: number; updatedRows: number; skipped: number; records: number } }

const buttonClass = 'button'

export default function HppUpdate({ active }: { active: boolean }) {
  const workerRef = useRef<Worker | null>(null)
  const selectedIdRef = useRef('')
  const [sourceFile, setSourceFile] = useState<File | null>(null)
  const [masterFile, setMasterFile] = useState<File | null>(null)
  const [csv, setCsv] = useState<CsvInfo | null>(null)
  const [json, setJson] = useState<JsonInfo | null>(null)
  const [mapping, setMapping] = useState<HppMapping>({ targetIndex: -1, brandIndex: null, variantIndex: null, identifierIndex: null, jsonNameField: '', costIndex: -1, hppField: '' })
  const [rows, setRows] = useState<MatchRow[]>([])
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0)
  const [selectedId, setSelectedId] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [masterSearch, setMasterSearch] = useState('')
  const [searchResults, setSearchResults] = useState<Candidate[]>([])
  const [result, setResult] = useState<HppExport | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    workerRef.current = worker
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const { type, payload } = event.data
      if (type === 'progress') { setBusy(true); setProgress(payload.stage) }
      if (type === 'files-loaded') {
        const headers = payload.csv.headers as string[]
        const fields = payload.json.fields as string[]
        setCsv(payload.csv); setJson(payload.json)
        setMapping({
          ...payload.guesses,
          costIndex: headers.findIndex(header => header.trim().toLowerCase() === 'cost amount'),
          hppField: fields.find(field => /hpp\s*average|average\s*hpp/i.test(field)) ?? fields.find(field => /hpp/i.test(field)) ?? '',
        })
        setRows([]); setResult(null); setStep(1); setBusy(false); setProgress(''); setError('')
      }
      if (type === 'matched') {
        setRows(payload.rows); setBusy(false); setProgress(''); setStep(2)
        const first = payload.rows.find((row: MatchRow) => row.status !== 'certain' || row.selectedMasterIndex == null) ?? payload.rows[0]
        selectedIdRef.current = first?.id ?? ''
        setSelectedId(selectedIdRef.current)
        if (first) worker.postMessage({ type: 'recommendations', rowId: first.id })
      }
      if (type === 'decision-updated') setRows(current => current.map(row => row.id === payload.row.id ? payload.row : row))
      if (type === 'recommendations-updated') setRows(current => current.map(row => row.id === payload.rowId ? { ...row, candidates: payload.candidates } : row))
      if (type === 'search-results' && payload.rowId === selectedIdRef.current) setSearchResults(payload.results)
      if (type === 'hpp-export-ready') { setResult(payload); setBusy(false); setProgress(''); setStep(3) }
      if (type === 'error') { setError(payload.message); setBusy(false); setProgress('') }
      if (type === 'canceled') { setBusy(false); setProgress(''); setError('Proses dibatalkan. Tidak ada file hasil yang dibuat.') }
    }
    worker.onerror = () => { setBusy(false); setError('Worker HPP gagal memproses file. Coba file yang lebih kecil.') }
    return () => worker.terminate()
  }, [])

  const selected = rows.find(row => row.id === selectedId) ?? null
  const counts = useMemo(() => ({
    certain: rows.filter(row => row.status === 'certain' && row.decision === 'use-json' && row.selectedMasterIndex != null).length,
    review: rows.filter(row => row.status === 'review' || row.status === 'certain' && row.decision === 'use-json' && row.selectedMasterIndex == null).length,
    unmatched: rows.filter(row => row.status === 'unmatched').length,
  }), [rows])
  function toggleStatusFilter(status: 'certain' | 'review' | 'unmatched') {
    setStatusFilter(current => current === status ? 'all' : status)
  }
  const visibleRows = rows.filter(row => {
    const matchesStatus = statusFilter === 'all' || statusFilter === 'review' && (row.status === 'review' || row.status === 'certain' && row.decision === 'use-json' && row.selectedMasterIndex == null) || statusFilter === row.status
    const matchesSearch = !search || `${row.sourceName} ${row.variant} ${row.finalName}`.toLowerCase().includes(search.toLowerCase())
    return matchesStatus && matchesSearch
  })
  const chosenCandidate = selected?.candidates.find(candidate => candidate.id === selected.chosenId)

  function load() {
    if (!sourceFile || !masterFile) { setError('Pilih CSV/XLSX sumber dan master JSON terlebih dahulu.'); return }
    setError(''); setBusy(true); setProgress('Membaca dan memvalidasi file…')
    workerRef.current?.postMessage({ type: 'load-files', source: sourceFile, json: masterFile })
  }
  function startMatch() {
    if (!csv || !json || mapping.targetIndex < 0 || mapping.costIndex < 0 || !mapping.jsonNameField || !mapping.hppField) {
      setError('Lengkapi mapping nama barang, Cost Amount, nama master, dan HPP Average.'); return
    }
    setError(''); setBusy(true); setProgress('Mencocokkan nama barang…'); setRows([]); setResult(null)
    workerRef.current?.postMessage({ type: 'match', ...mapping, hppMode: true })
  }
  function chooseCandidate(candidate: Candidate) {
    if (!selected) return
    workerRef.current?.postMessage({ type: 'decide', rowId: selected.id, decision: 'use-json', candidateId: candidate.id })
    workerRef.current?.postMessage({ type: 'recommendations', rowId: selected.id })
    workerRef.current?.postMessage({ type: 'search', query: '', rowId: selected.id })
    setMasterSearch('')
    setSearchResults([])
  }
  function searchMaster(value: string) {
    setMasterSearch(value)
    if (selected) workerRef.current?.postMessage({ type: 'search', query: value, rowId: selected.id })
  }
  function download(name: string, content: string, mime = 'application/json;charset=utf-8') {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a'); link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url)
  }

  return <section className="hpp-module" hidden={!active}>
    <div className="page-heading"><div><div className="eyebrow">KATALOG PRODUK <span>•</span> PEMBARUAN HPP</div><h1>Update HPP Average</h1><p>Cocokkan Cost Amount dari file sumber dan buat salinan master JSON dengan HPP yang diperbarui.</p></div><button className={`${buttonClass} button-quiet`} disabled={busy} onClick={() => { workerRef.current?.postMessage({ type: 'reset' }); setSourceFile(null); setMasterFile(null); setCsv(null); setJson(null); setRows([]); setResult(null); setStep(0); setError('') }}>Proses baru</button></div>
    <section className="stepper" aria-label="Tahapan update HPP">{['File', 'Mapping', 'Pencocokan', 'JSON baru'].map((label, index) => <button key={label} className={`step-item ${step === index ? 'current' : ''} ${step > index ? 'complete' : ''}`} onClick={() => { if (index === 0 || index === 1 && csv && json || index === 2 && rows.length || index === 3 && result) setStep(index as 0 | 1 | 2 | 3) }}><span className="step-number">{step > index ? '✓' : `0${index + 1}`}</span><span>{label}</span>{index < 3 && <span className="step-line" />}</button>)}</section>
    {error && <div className="error-banner" role="alert"><span className="error-mark">!</span><span>{error}</span><button onClick={() => setError('')} aria-label="Tutup pesan">×</button></div>}
    {busy && <div className="progress-strip"><div className="progress-heading"><span className="spinner" />{progress || 'Memproses…'}<button className="text-button" onClick={() => workerRef.current?.postMessage({ type: 'cancel' })}>Batalkan</button></div><div className="progress-track"><span style={{ width: '65%' }} /></div></div>}

    {step === 0 && <section className="step-panel"><div className="section-title-row"><div><span className="section-kicker">LANGKAH 01</span><h2>Tambahkan file HPP</h2><p>CSV/XLSX menyediakan Cost Amount; JSON menjadi master barang yang akan diperbarui.</p></div><div className="format-pills"><span>.CSV / .XLSX</span><span>.JSON</span></div></div><div className="upload-grid"><div className="upload-card"><div className="upload-icon csv">⇧</div><div className="upload-card-copy"><div className="upload-card-title">CSV atau XLSX sumber</div><p>File katalog berisi nama barang dan Cost Amount.</p></div><label className="hpp-file-picker">Pilih file sumber<input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => setSourceFile(event.target.files?.[0] ?? null)} />{sourceFile && <span>{sourceFile.name}</span>}</label></div><div className="upload-card"><div className="upload-icon json">◇</div><div className="upload-card-copy"><div className="upload-card-title">Master barang JSON</div><p>JSON ini disalin utuh; hanya HPP Average record terpilih yang diubah.</p></div><label className="hpp-file-picker">Pilih file JSON<input type="file" accept=".json,application/json" onChange={event => setMasterFile(event.target.files?.[0] ?? null)} />{masterFile && <span>{masterFile.name}</span>}</label></div></div><div className="privacy-banner"><div className="privacy-icon">✓</div><div><b>Pemrosesan lokal</b><span>File tidak dikirim ke server. Hasil akhir berupa file JSON baru dengan struktur master yang sama.</span></div><span className="secure-tag"><i /> PRIVAT</span></div><div className="panel-footer"><span className="footer-hint">Cost Amount → HPP Average</span><button className="button button-primary" disabled={busy || !sourceFile || !masterFile} onClick={load}>Periksa file<Arrow /></button></div></section>}

    {step === 1 && csv && json && <section className="step-panel mapping-panel"><div className="section-title-row"><div><span className="section-kicker">LANGKAH 02</span><h2>Konfirmasi mapping HPP</h2><p>Tentukan kolom barang dan Cost Amount, serta field nama dan HPP Average pada master JSON.</p></div><span className="mapping-status">{csv.rows.toLocaleString('id-ID')} baris · {json.records.toLocaleString('id-ID')} record JSON</span></div>{csv.format === "xlsx" && csv.sheetNames.length > 1 && <div className="worksheet-picker"><label htmlFor="hpp-source-sheet">Pilih sheet sumber</label><select id="hpp-source-sheet" value={csv.selectedSheet} disabled={busy} onChange={event => { setBusy(true); workerRef.current?.postMessage({ type: "select-sheet", sheetName: event.target.value }) }}>{csv.sheetNames.map(sheet => <option key={sheet} value={sheet}>{sheet}</option>)}</select><small>Mapping diperbarui saat sheet dipilih.</small></div>}
      <div className="mapping-layout hpp-mapping-layout"><div className="mapping-form"><div className="mapping-card"><div className="mapping-card-head"><span className="mapping-icon coral">▤</span><div><b>Kolom CSV</b><small>Sumber nama, identitas, dan nilai HPP baru</small></div></div><FieldSelect label="Nama barang CSV" value={mapping.targetIndex} options={csv.headers} required onChange={value => setMapping(current => ({ ...current, targetIndex: value }))} /><FieldSelect label="Merek / Category" value={mapping.brandIndex ?? -1} options={csv.headers} optional onChange={value => setMapping(current => ({ ...current, brandIndex: value < 0 ? null : value }))} /><FieldSelect label="Nama varian CSV" value={mapping.variantIndex ?? -1} options={csv.headers} optional onChange={value => setMapping(current => ({ ...current, variantIndex: value < 0 ? null : value }))} /><FieldSelect label="ID atau SKU untuk laporan" value={mapping.identifierIndex ?? -1} options={csv.headers} optional onChange={value => setMapping(current => ({ ...current, identifierIndex: value < 0 ? null : value }))} /><FieldSelect label="Kolom Cost Amount" value={mapping.costIndex} options={csv.headers} required onChange={value => setMapping(current => ({ ...current, costIndex: value }))} /></div>
        <div className="mapping-card"><div className="mapping-card-head"><span className="mapping-icon lavender">◇</span><div><b>Master JSON</b><small>Field nama untuk pencocokan dan field HPP yang diperbarui</small></div></div><FieldSelect label="Field nama master JSON" value={mapping.jsonNameField} options={json.fields} required onChange={value => setMapping(current => ({ ...current, jsonNameField: value }))} /><FieldSelect label="Field HPP Average JSON" value={mapping.hppField} options={json.fields} required onChange={value => setMapping(current => ({ ...current, hppField: value }))} /></div>
      </div><aside className="mapping-aside"><div className="aside-label">✦ &nbsp; PREVIEW MAPPING</div><div className="mapping-sample hpp-mapping-sample"><span className="sample-label">NAMA + VARIAN</span><strong>{[csv.preview[1]?.[mapping.targetIndex], mapping.variantIndex == null ? '' : csv.preview[1]?.[mapping.variantIndex]].filter(Boolean).join(' - ') || 'Nama barang - Varian'}</strong><div className="sample-divider" /><span className="sample-label">CATEGORY + NAMA + VARIAN</span><strong>{[[mapping.brandIndex == null ? '' : csv.preview[1]?.[mapping.brandIndex], csv.preview[1]?.[mapping.targetIndex]].filter(Boolean).join(' '), mapping.variantIndex == null ? '' : csv.preview[1]?.[mapping.variantIndex]].filter(Boolean).join(' - ') || 'Merek Nama barang - Varian'}</strong><div className="sample-divider" /><span className="sample-label">PEMBARUAN HPP</span><strong>{csv.preview[1]?.[mapping.costIndex] || 'Cost Amount'} → {mapping.hppField || 'HPP Average'}</strong></div><div className="matching-note"><div className="note-icon">ⓘ</div><p>Nama, merek, dan varian membantu pencocokan. Hanya field HPP Average pada record terpilih yang diperbarui.</p></div><div className="spec-chips"><span>Cost Amount wajib</span><span>JSON sumber tetap utuh</span></div></aside></div>
      <div className="panel-footer"><button className="button button-quiet" onClick={() => setStep(0)}>Kembali</button><span className="footer-hint">Cost Amount → HPP Average</span><button className="button button-primary" disabled={busy || mapping.targetIndex < 0 || mapping.costIndex < 0 || !mapping.jsonNameField || !mapping.hppField} onClick={startMatch}>Mulai pencocokan<Arrow /></button></div></section>}

    {step === 2 && <section className="results-panel"><div className="results-heading"><div><span className="section-kicker">LANGKAH 03</span><h2>Tinjau pasangan HPP</h2><p>Baris ambigu dan record JSON duplikat memerlukan pilihan operator sebelum HPP diperbarui.</p></div><button className="button button-primary" disabled={busy || !rows.length} onClick={() => { setBusy(true); setProgress('Membuat dan memvalidasi JSON baru…'); workerRef.current?.postMessage({ type: 'export-hpp', costIndex: mapping.costIndex, hppField: mapping.hppField }) }}>Preview JSON<Arrow /></button></div><div className="metric-row"><Metric label="Siap diperbarui" value={counts.certain} tone="green" active={statusFilter === 'certain'} onClick={() => toggleStatusFilter('certain')} /><Metric label="Perlu pilihan" value={counts.review} tone="amber" active={statusFilter === 'review'} onClick={() => toggleStatusFilter('review')} /><Metric label="Belum cocok" value={counts.unmatched} tone="gray" active={statusFilter === 'unmatched'} onClick={() => toggleStatusFilter('unmatched')} /><Metric label="Total barang" value={json?.records ?? 0} tone="purple" /></div><div className="result-workspace hpp-result-workspace"><div className="results-list"><div className="results-toolbar"><div className="search-box"><span>⌕</span><input aria-label="Cari nama barang" value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari nama barang…" /></div><select className="sort-select" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="all">Semua status</option><option value="certain">Siap diperbarui</option><option value="review">Perlu pilihan</option><option value="unmatched">Belum cocok</option></select></div><div className="list-caption"><b>{visibleRows.length} <span>baris</span></b><span>Nilai HPP baru dari Cost Amount</span></div><div className="match-table-wrap"><table className="match-table"><thead><tr><th>BARIS SUMBER</th><th>MASTER JSON</th><th>COST AMOUNT</th><th>STATUS</th></tr></thead><tbody>{visibleRows.slice(0, 500).map(row => <tr key={row.id} className={selectedId === row.id ? 'selected' : ''} onClick={() => { selectedIdRef.current = row.id; setSelectedId(row.id); setMasterSearch(''); setSearchResults([]); workerRef.current?.postMessage({ type: 'recommendations', rowId: row.id }) }}><td><b className="source-name">{row.sourceName || 'Nama kosong'}</b><span className="source-meta">Record CSV {row.sourceIndex + 2}{row.variant ? ` · ${row.variant}` : ''}</span></td><td><b className="candidate-name">{row.finalName !== row.sourceName ? row.finalName : row.candidates[0]?.name ?? '—'}</b></td><td><span className="score-value">{row.costAmount || '—'}</span></td><td><HppStatus row={row} /></td></tr>)}</tbody></table>{visibleRows.length > 500 && <div className="list-more">Menampilkan 500 dari {visibleRows.length} baris.</div>}</div></div><aside className="detail-panel">{selected ? <><div className="detail-top"><div><span className="section-kicker">DETAIL HPP</span><span className="record-index">Record CSV {selected.sourceIndex + 2}</span></div><HppStatus row={selected} /></div><div className="compare-block"><span className="compare-label">NAMA BARANG</span><p>{selected.sourceName}</p><span className="compare-label hpp-cost-label">COST AMOUNT</span><p>{selected.costAmount || '—'}</p></div><div className="candidate-head"><b>Kandidat master</b><span>Skor</span></div>{selected.candidates.slice(0, 3).map(candidate => <button key={candidate.id} className={`candidate-option ${selected.chosenId === candidate.id ? 'picked' : ''}`} onClick={() => chooseCandidate(candidate)}><span className="candidate-radio"><i /></span><span className="candidate-option-name"><b>{candidate.name}</b><small>{candidate.reason}</small></span><span className="candidate-score">{candidate.score}%</span></button>)}{!selected.candidates.length && <div className="empty-candidate">Belum ada kandidat otomatis. Cari nama master di bawah.</div>}
      {chosenCandidate && <div className="hpp-record-choice"><b>{(chosenCandidate.recordOptions?.length ?? 0) > 1 ? 'Pilih record JSON yang akan diperbarui' : 'Record tujuan HPP'}</b>{(chosenCandidate.recordOptions ?? []).map(option => <button key={option.index} className={`hpp-record-option ${selected.selectedMasterIndex === option.index ? 'selected' : ''}`} onClick={() => workerRef.current?.postMessage({ type: 'select-master-record', rowId: selected.id, recordIndex: option.index })}><span className="candidate-radio"><i /></span><span>{option.identity}<small>Record JSON {option.index + 1} · HPP saat ini {String(option.hppValue ?? '—')}</small></span>{selected.selectedMasterIndex === option.index && <b>Dipilih</b>}</button>)}</div>}
      <div className="manual-search"><label htmlFor="hpp-master-search">Cari di seluruh master</label><div className="master-search-input"><span>⌕</span><input id="hpp-master-search" value={masterSearch} onChange={event => searchMaster(event.target.value)} placeholder="Nama barang…" /></div>{searchResults.slice(0, 5).map(candidate => <button key={candidate.id} className="search-result" onClick={() => { chooseCandidate(candidate); setSearchResults([]) }}><span>{candidate.name}</span><span>Gunakan</span></button>)}</div>{selected.decision === 'use-json' && <button className="reset-decision" onClick={() => workerRef.current?.postMessage({ type: 'decide', rowId: selected.id, decision: 'pending' })}>Batalkan pilihan kandidat</button>}</> : <div className="select-row-empty">Pilih baris untuk melihat kandidat.</div>}</aside></div><div className="panel-footer"><button className="button button-quiet" onClick={() => setStep(1)}>Kembali ke mapping</button><span className="footer-hint">Tidak ada field selain HPP Average yang berubah</span><button className="button button-primary" disabled={busy || !rows.length} onClick={() => { setBusy(true); setProgress('Membuat dan memvalidasi JSON baru…'); workerRef.current?.postMessage({ type: 'export-hpp', costIndex: mapping.costIndex, hppField: mapping.hppField }) }}>Buat JSON baru<Arrow /></button></div></section>}

    {step === 3 && result && <section className="step-panel export-panel"><div className="section-title-row"><div><span className="section-kicker">LANGKAH 04</span><h2>JSON master baru siap</h2><p>Semua record dan struktur JSON sumber dipertahankan; hanya field HPP Average pada record terpilih yang diubah.</p></div><span className="validated-tag">✓ JSON tervalidasi</span></div><div className="export-success"><div className="success-icon">✓</div><div><b>Hasil HPP berhasil dibuat</b><span>{result.summary.records.toLocaleString('id-ID')} record · {result.summary.updated.toLocaleString('id-ID')} HPP diperbarui · {result.summary.skipped.toLocaleString('id-ID')} baris dilewati</span></div><span className="integrity-label">JSON UTUH</span></div><div className="export-file-card"><div className="file-type-icon"><span>JSON</span></div><div className="export-file-info"><b>{result.fileName}</b><span>Array dan urutan record mengikuti master JSON sumber.</span><span className="file-properties">Field yang diubah: {mapping.hppField}</span></div><button className="button button-primary" onClick={() => download(result.fileName, result.jsonContent)}><span>⇩</span> Unduh JSON</button></div><div className="report-file-card"><div className="report-icon">▤</div><div><b>Data HPP diperbarui untuk review</b><span>{result.updatedReviewCount.toLocaleString("id-ID")} baris · {result.updatedReviewName} · Nama JSON/CSV dan HPP sebelum/sesudah</span></div><button className="button button-quiet" disabled={!result.updatedReviewCount} onClick={() => download(result.updatedReviewName, result.updatedReview, "text/csv;charset=utf-8")}>Unduh CSV</button></div><div className="report-file-card"><div className="report-icon">▤</div><div><b>Data yang dilewati</b><span>{result.skippedDataCount.toLocaleString("id-ID")} baris · {result.skippedDataName} · Kolom sumber asli, status, dan alasan</span></div><button className="button button-quiet" disabled={!result.skippedDataCount} onClick={() => download(result.skippedDataName, result.skippedData, "text/csv;charset=utf-8")}>Unduh CSV</button></div><div className="report-file-card"><div className="report-icon">▤</div><div><b>Laporan pembaruan HPP</b><span>{result.reportName} · status dan alasan per baris CSV</span></div><button className="button button-quiet" onClick={() => download(result.reportName, result.report, 'text/csv;charset=utf-8')}>Unduh laporan</button></div><div className="export-metrics"><ExportMetric label="HPP diperbarui" value={result.summary.updated} tone="green" /><ExportMetric label="Baris dilewati" value={result.summary.skipped} tone="gray" /><ExportMetric label="Record JSON" value={result.summary.records} tone="purple" /></div><div className="panel-footer"><button className="button button-quiet" onClick={() => setStep(2)}>Kembali ke hasil</button><span className="footer-hint">File JSON sumber tidak ditimpa</span><button className="button button-primary" onClick={() => download(result.fileName, result.jsonContent)}>Unduh JSON</button></div></section>}
  </section>
}

function Arrow() { return <span aria-hidden="true">→</span> }
function FieldSelect({ label, value, options, onChange, optional = false, required = false }: { label: string; value: number | string; options: string[]; onChange: (value: any) => void; optional?: boolean; required?: boolean }) { return <label className="mapping-select"><span>{label}{required && <b className="hpp-required">Wajib</b>}{optional && <small className="hpp-optional">Opsional</small>}</span><select value={value} onChange={event => onChange(typeof value === "number" ? Number(event.target.value) : event.target.value)}>{optional && <option value={-1}>Tidak digunakan</option>}{typeof value === "number" && value < 0 && !optional && <option value={-1}>Pilih kolom…</option>}{typeof value === "string" && value === "" && <option value="">Pilih field…</option>}{options.map((option, index) => <option key={`${option}-${index}`} value={typeof value === "number" ? index : option}>{typeof value === "number" ? `${option || `Kolom ${index + 1}`} · kolom ${index + 1}` : option}</option>)}</select></label> }
function HppStatus({ row }: { row: MatchRow }) { const needsRecord = row.status === 'certain' && row.decision === 'use-json' && row.selectedMasterIndex == null; const label = needsRecord ? 'Pilih record JSON' : row.status === 'certain' && row.decision === 'use-json' ? 'Siap diperbarui' : row.status === 'review' ? 'Perlu tinjau' : row.status === 'unmatched' ? 'Belum cocok' : row.decision === 'use-json' ? 'Dipilih' : 'Perlu pilihan'; const tone = row.status === 'certain' && row.decision === 'use-json' && !needsRecord ? 'badge-green' : row.status === 'review' || needsRecord ? 'badge-amber' : 'badge-muted'; return <span className={`status-badge ${tone}`}><i />{label}</span> }
function Metric({ label, value, tone, active = false, onClick }: { label: string; value: number; tone: string; active?: boolean; onClick?: () => void }) { const content = <><span className="metric-icon">{tone === "green" ? "✓" : tone === "amber" ? "⌕" : tone === "purple" ? "▦" : "▤"}</span><div><span>{label}</span><b>{value.toLocaleString("id-ID")}</b></div></>; return onClick ? <button type="button" className={"metric-card metric-card-button " + tone + (active ? " active" : "")} aria-label={label + ": " + value.toLocaleString("id-ID") + " baris"} aria-pressed={active} onClick={onClick}>{content}</button> : <div className={"metric-card " + tone}>{content}</div> }
function ExportMetric({ label, value, tone }: { label: string; value: number; tone: string }) { return <div className={`export-metric ${tone}`}><span className="export-metric-label">{label}</span><b>{value.toLocaleString('id-ID')}</b></div> }
