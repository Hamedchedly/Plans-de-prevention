import { Fragment, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { getReferentiel, type Referentiel } from '../lib/refdata'
import { searchNatures } from '../lib/rules'
import { importReferentielV4 } from '../lib/referentiel'
import { checkReferentielFile, downloadJson, exportReferentiel, lastReferentielLoad } from '../lib/referentielIO'
import { addressOf, type AlertRow, type OrderRow, type Profile, type Role } from '../lib/types'
import { Badge, Button, Card, Notice, PageHeader, errMsg, fieldClass } from '../components/ui'
import { DEFAULT_ZIP_NAME_TEMPLATE } from '../lib/sheet'
import { CompaniesSection, CompanyProposalsSection } from './AdminCompanies'
import { DataSection } from './AdminData'
import { startImpersonation } from '../lib/impersonation'
import ProfileDialog from '../components/ProfileDialog'
import { CreatorsSection, Folded, NonRegisteredCreators, TemplatesSection } from './AdminOps'
import ImportPage from './Import'
import { adminPageLabel, visibleAdminGroups } from '../lib/adminNav'
import { ControlsSection } from './AdminControls'
import LotTermsCard from '../components/LotTermsCard'
import { CommunicationsSection } from './Communications'
import { ArchivePurgeSection } from './AdminArchive'
import { ExclusionRulesSection } from './AdminExclusions'
import CorbeillePanel from '../components/CorbeillePanel'

/** Une page d'administration, choisie par l'adresse (/administration/:section). */
export default function Admin({ section }: { section: string }) {
  const { can, profile } = useAuth()
  const isSuper = can('SUPER_ADMIN')
  const allowed = visibleAdminGroups(isSuper).some((g) => g.pages.some((p) => p.key === section))
  return (
    <div className="space-y-5">
      <PageHeader title={adminPageLabel(section)} subtitle="Administration" />
      {!allowed && <Notice tone="error">Cette page n’est pas accessible avec votre rôle.</Notice>}
      {allowed && section === 'alertes' && <AlertsSection />}
      {allowed && section === 'controles' && <ControlsSection />}
      {allowed && section === 'validations' && <><ValidationsSection /><CompanyProposalsSection /></>}
      {allowed && section === 'tracabilite' && <TraceSection />}
      {allowed && section === 'perimetre' && <ScopeSection />}
      {allowed && section === 'referentiels' && <>
        <ReferentielSection userId={profile?.user_id ?? ''} />
        <LotTermsCard />
      </>}
      {allowed && section === 'entreprises' && <CompaniesSection />}
      {allowed && section === 'donnees' && <DataSection />}
      {allowed && section === 'fichiers' && <FileNameSection />}
      {allowed && section === 'modeles' && <TemplatesSection />}
      {allowed && section === 'communications' && <CommunicationsSection />}
      {allowed && section === 'archivage' && <ArchivePurgeSection />}
      {allowed && section === 'corbeille' && <CorbeillePanel />}
      {allowed && section === 'marches' && <ExclusionRulesSection kind="ENTREPRISE" />}
      {allowed && section === 'mots-cles' && <ExclusionRulesSection kind="MOT_CLE" />}
      {allowed && section === 'utilisateurs' && <>
        <CreatorsSection />
        {isSuper && <UsersSection />}
        <NonRegisteredCreators />
      </>}
      {allowed && section === 'import' && <ImportPage />}
    </div>
  )
}

function AlertsSection() {
  const { can } = useAuth()
  const [rows, setRows] = useState<AlertRow[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [ref, setRef] = useState<Referentiel | null>(null)
  /** Option proposée sélectionnée, en attente de confirmation (rien n'est enregistré avant « Confirmer le choix »). */
  const [choice, setChoice] = useState<Record<string, number>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<'OUVERTES' | 'VALIDEES' | 'TOUTES'>('OUVERTES')

  const load = async () => {
    const { data, error } = await supabase.from('alerts').select('*').order('code')
    if (error) setErr(error.message); else setRows((data ?? []) as AlertRow[])
  }
  useEffect(() => { void load() }, [])
  useEffect(() => { void getReferentiel().then(setRef).catch(() => setRef(null)) }, [])

  const decide = async (code: string, status: 'VALIDE' | 'IGNORE') => {
    const { error } = await supabase.rpc('decide_alert', { p_code: code, p_status: status, p_comment: drafts[code] ?? null })
    if (error) setErr(error.message); else { setErr(null); void load() }
  }

  /** Confirmation d'une option : le premier choix est la proposition (VALIDE), les autres des modifications (MODIFIE). */
  const confirmChoice = async (a: AlertRow) => {
    const i = choice[a.code]
    if (i === undefined || !a.options?.[i]) return
    const { error } = await supabase.rpc('decide_alert_edit', {
      p_code: a.code, p_status: i === 0 ? 'VALIDE' : 'MODIFIE', p_comment: drafts[a.code] ?? null, p_proposal: a.options[i],
    })
    if (error) { setErr(error.message); return }
    setErr(null)
    setChoice((c) => { const next = { ...c }; delete next[a.code]; return next })
    void load()
  }

  const startEdit = (a: AlertRow) => { setEditing(a.code); setQuery(''); setPicked([]); setErr(null) }
  const togglePick = (label: string) => setPicked((p) => (p.includes(label) ? p.filter((x) => x !== label) : [...p, label]))
  /** Enregistre les natures choisies dans le référentiel comme proposition corrigée (MODIFIE). */
  const saveEdit = async (a: AlertRow) => {
    if (!picked.length) { setErr('Choisissez au moins une nature dans le référentiel.'); return }
    const { error } = await supabase.rpc('decide_alert_edit', {
      p_code: a.code, p_status: 'MODIFIE', p_comment: drafts[a.code] ?? null, p_proposal: picked.join(' ; '),
    })
    if (error) { setErr(error.message); return }
    setErr(null); setEditing(null); void load()
  }

  const hits = ref && query.trim() ? searchNatures(query, ref.natures, ref.vocab, ref.lotNameByCode, 12) : []
  const open = (a: AlertRow) => a.status === 'A_VALIDER' || a.status === 'APPLIQUE_A_VALIDER'
  const shown = filter === 'OUVERTES' ? rows.filter(open) : filter === 'VALIDEES' ? rows.filter((a) => a.status === 'VALIDE') : rows
  const tone = (s: AlertRow['status']) => (s === 'VALIDE' ? 'ok' : s === 'IGNORE' ? 'off' : s === 'MODIFIE' ? 'warn' : 'default') as 'ok' | 'off' | 'warn' | 'default'
  const canDecide = can('RESPONSABLE', 'SUPER_ADMIN')

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <h2 className="mr-auto font-semibold">Alertes d’incohérence ({shown.length})</h2>
        <select className={fieldClass + ' w-auto'} value={filter} onChange={(e) => setFilter(e.target.value as 'OUVERTES' | 'VALIDEES' | 'TOUTES')}>
          <option value="OUVERTES">À traiter</option>
          <option value="VALIDEES">Validées</option>
          <option value="TOUTES">Toutes</option>
        </select>
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      {!canDecide && <Notice>Réservé aux responsables.</Notice>}
      <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
      {shown.map((a) => (
        <Card key={a.code}>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono">{a.code}</span><Badge>{a.type}</Badge><Badge tone={tone(a.status)}>{a.status.replace(/_/g, ' ')}</Badge>
          </div>
          <div className="text-sm font-medium">{a.object}</div>
          <p className="mt-1 text-sm">{a.finding}</p>

          {editing === a.code ? (
            <div className="mt-3 space-y-3 rounded-md border border-dashed border-border p-3">
              <p className="text-xs font-medium text-muted-foreground">Choisir les natures dans le référentiel</p>
              {picked.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {picked.map((l) => (
                    <button key={l} type="button" onClick={() => togglePick(l)}
                      className="rounded-full border border-primary bg-primary/10 px-3 py-1 text-left text-xs font-semibold">
                      ✓ {l} <span className="text-muted-foreground">×</span>
                    </button>
                  ))}
                </div>
              )}
              <input className={fieldClass + ' w-full'} placeholder="Rechercher une nature (ex. chute, flocage, PMR)" value={query} onChange={(e) => setQuery(e.target.value)} />
              {!ref && <p className="text-xs text-muted-foreground">Référentiel en cours de chargement…</p>}
              {query.trim() && ref && (
                <div className="max-h-64 space-y-1 overflow-y-auto">
                  {hits.length === 0 && <p className="text-xs text-muted-foreground">Aucune nature trouvée.</p>}
                  {hits.map((h) => {
                    const on = picked.includes(h.nature.label)
                    return (
                      <button key={h.nature.id} type="button" onClick={() => togglePick(h.nature.label)} aria-pressed={on}
                        className={`flex w-full flex-col rounded-md border px-3 py-1.5 text-left text-sm ${on ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted'}`}>
                        <span>{on ? '✓ ' : ''}{h.nature.label}</span>
                        <span className="text-xs font-normal text-muted-foreground">{h.nature.groupLabel ?? ''}</span>
                      </button>
                    )
                  })}
                </div>
              )}
              <input className={fieldClass + ' w-full'} placeholder="Commentaire (optionnel)" value={drafts[a.code] ?? ''}
                onChange={(e) => setDrafts({ ...drafts, [a.code]: e.target.value })} />
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void saveEdit(a)} disabled={!canDecide || picked.length === 0}>Enregistrer la modification</Button>
                <Button variant="ghost" onClick={() => setEditing(null)}>Annuler</Button>
              </div>
            </div>
          ) : (
            <>
              <p className="mt-1 text-sm text-muted-foreground">Proposition : {a.proposal}</p>
              {a.decision_comment && <p className="mt-1 text-xs text-muted-foreground">Commentaire : {a.decision_comment}</p>}
              {a.options && a.options.length > 0 && (
                <div className="mt-3 space-y-1.5">
                  <p className="text-xs font-medium text-muted-foreground">Choisir une option, puis confirmer :</p>
                  {a.options.map((o, i) => {
                    const on = choice[a.code] === i
                    return (
                      <button key={o} type="button" aria-pressed={on} disabled={!canDecide}
                        onClick={() => setChoice({ ...choice, [a.code]: i })}
                        className={`w-full rounded-md border px-3 py-2 text-left text-sm disabled:opacity-50 ${on ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted'}`}>
                        {on ? '✓ ' : ''}{o}
                      </button>
                    )
                  })}
                  <Button onClick={() => void confirmChoice(a)} disabled={!canDecide || choice[a.code] === undefined}>Confirmer le choix</Button>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <input className={fieldClass + ' flex-1 min-w-[200px]'} placeholder="Commentaire (optionnel)" value={drafts[a.code] ?? ''}
                  onChange={(e) => setDrafts({ ...drafts, [a.code]: e.target.value })} />
                <Button onClick={() => void decide(a.code, 'VALIDE')} disabled={!canDecide}>Valider</Button>
                <Button variant="ghost" onClick={() => startEdit(a)} disabled={!canDecide}>Modifier</Button>
                <Button variant="ghost" onClick={() => void decide(a.code, 'IGNORE')} disabled={!canDecide}>Ignorer</Button>
              </div>
            </>
          )}
        </Card>
      ))}
      </div>
      {shown.length === 0 && <Notice>Aucune alerte dans cette vue.</Notice>}
    </div>
  )
}

interface Proposal {
  id: number; kind: 'NATURE_NOUVELLE' | 'NATURE_REGLE' | 'CORPS_NAAC'; nature_id: number | null
  payload: { label?: string; lots?: number[]; risks?: string[]; measures?: string[]; naac?: string; corps_label?: string; lot_code?: number }
  reason: string | null; created_by: string; created_at: string
}

/** Ce que le Super Admin doit valider avant généralisation : propositions de référentiel et demandes d'exclusion. */
function ValidationsSection() {
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [requests, setRequests] = useState<{ order_number: string; scope_request_reason: string | null; scope_request_by: string | null }[]>([])
  const [lots, setLots] = useState<Record<number, string>>({})
  const [emails, setEmails] = useState<Record<string, string>>({})
  const [comments, setComments] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)

  const load = async () => {
    setErr(null)
    const [p, r, l, pr] = await Promise.all([
      supabase.from('referential_proposals').select('id,kind,nature_id,payload,reason,created_by,created_at').eq('status', 'EN_ATTENTE').order('created_at'),
      supabase.from('orders').select('order_number,scope_request_reason,scope_request_by').eq('scope_request_status', 'EN_ATTENTE'),
      supabase.from('lots').select('code,name'),
      supabase.from('profiles').select('user_id,email'),
    ])
    const e = [p, r, l, pr].find((x) => x.error)?.error
    if (e) { setErr(e.message); return }
    setProposals((p.data ?? []) as Proposal[])
    setRequests((r.data ?? []) as typeof requests)
    setLots(Object.fromEntries((l.data ?? []).map((x: { code: number; name: string }) => [x.code, x.name])))
    setEmails(Object.fromEntries((pr.data ?? []).map((x: { user_id: string; email: string | null }) => [x.user_id, x.email ?? x.user_id])))
  }
  // Chargement unique au montage : `load` ne lit que des états de cette section.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [])

  const [adjust, setAdjust] = useState<Record<number, { label: string; lots: number[]; lot?: number }>>({})
  const adjustFor = (p: Proposal) => adjust[p.id] ?? { label: p.payload.label ?? '', lots: p.payload.lots ?? [], lot: p.payload.lot_code }

  const decideProposal = async (p: Proposal, approve: boolean, modified = false) => {
    const c = comments[`p${p.id}`] ?? null
    const a = adjustFor(p)
    let error: { message: string } | null = null
    if (p.kind === 'CORPS_NAAC') {
      ({ error } = await supabase.rpc('decide_corps_naac', { p_id: p.id, p_approve: approve, p_comment: c, p_lot: modified ? a.lot ?? null : null }))
    } else {
      const adjusted = modified && approve
        ? { ...p.payload, label: a.label.trim(), lots: a.lots }
        : undefined
      ;({ error } = await supabase.rpc('decide_referential', {
        p_id: p.id, p_status: approve ? (modified ? 'AJUSTEE' : 'APPROUVEE') : 'REFUSEE', p_comment: c, p_adjusted: adjusted ?? null,
      }))
    }
    if (error) setErr(error.message); else void load()
  }

  const decideRequest = async (orderNumber: string, approve: boolean) => {
    const { error } = await supabase.rpc('decide_scope_exclusion', { p_order: orderNumber, p_approve: approve, p_comment: comments[`o${orderNumber}`] ?? null })
    if (error) setErr(error.message); else void load()
  }

  const describe = (p: Proposal) => {
    const names = (ids: number[] = []) => ids.map((i) => lots[i] ?? i).join(', ') || '—'
    if (p.kind === 'CORPS_NAAC') return `Correspondance ${p.payload.naac} · « ${p.payload.corps_label} » → ${lots[p.payload.lot_code ?? 0] ?? '—'}`
    if (p.kind === 'NATURE_NOUVELLE') return `Nouvelle nature : « ${p.payload.label} » · lots : ${names(p.payload.lots)}`
    return `Règle de la nature n°${p.nature_id} · lots : ${names(p.payload.lots)} · risques : ${(p.payload.risks ?? []).join(', ') || '—'}`
  }

  return (
    <div className="space-y-4">
      <h2 className="font-semibold">Validations en attente</h2>
      <p className="text-sm text-muted-foreground">Rien n’est généralisé aux autres utilisateurs avant votre décision. Vous pouvez approuver, refuser ou commenter.</p>
      {err && <Notice tone="error">{err}</Notice>}

      <h3 className="pt-2 text-sm font-semibold">Référentiel ({proposals.length})</h3>
      {proposals.map((p) => (
        <Card key={p.id}>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge>{p.kind === 'NATURE_NOUVELLE' ? 'Nouvelle nature' : p.kind === 'NATURE_REGLE' ? 'Règle de nature' : 'Correspondance NAAC'}</Badge>
            <span>par {emails[p.created_by] ?? p.created_by}</span>
            <span>{new Date(p.created_at).toLocaleString('fr-FR')}</span>
          </div>
          <p className="text-sm">{describe(p)}</p>
          {p.reason && <p className="mt-1 text-xs text-muted-foreground">Motif : {p.reason}</p>}
          {p.kind === 'CORPS_NAAC' ? (
            <div className="mt-2 flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Lot retenu :</span>
              <select className={fieldClass + ' w-auto'} value={adjustFor(p).lot ?? ''} onChange={(e) => setAdjust({ ...adjust, [p.id]: { ...adjustFor(p), lot: Number(e.target.value) } })}>
                {Object.entries(lots).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {p.kind === 'NATURE_NOUVELLE' && (
                <input className={fieldClass} value={adjustFor(p).label} onChange={(e) => setAdjust({ ...adjust, [p.id]: { ...adjustFor(p), label: e.target.value } })} />
              )}
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-3 text-sm">
                {Object.entries(lots).map(([code, name]) => {
                  const on = adjustFor(p).lots.includes(Number(code))
                  return (
                    <label key={code} className="flex items-center gap-2">
                      <input type="checkbox" checked={on} onChange={() => {
                        const cur = adjustFor(p).lots
                        const next = on ? cur.filter((x) => x !== Number(code)) : [...cur, Number(code)]
                        setAdjust({ ...adjust, [p.id]: { ...adjustFor(p), lots: next } })
                      }} />
                      {name}
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <input className={fieldClass + ' min-w-[200px] flex-1'} placeholder="Commentaire (optionnel)" value={comments[`p${p.id}`] ?? ''}
              onChange={(e) => setComments({ ...comments, [`p${p.id}`]: e.target.value })} />
            <Button onClick={() => void decideProposal(p, true)}>Approuver</Button>
            <Button variant="ghost" onClick={() => void decideProposal(p, true, true)}>Approuver avec modifications</Button>
            <Button variant="ghost" onClick={() => void decideProposal(p, false)}>Refuser</Button>
          </div>
        </Card>
      ))}
      {proposals.length === 0 && <Notice>Aucune proposition de référentiel en attente.</Notice>}

      <h3 className="pt-2 text-sm font-semibold">Exclusions du périmètre ({requests.length})</h3>
      {requests.map((r) => (
        <Card key={r.order_number}>
          <div className="font-mono text-xs text-muted-foreground">{r.order_number}</div>
          <p className="mt-1 text-sm">Motif : {r.scope_request_reason ?? '—'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <input className={fieldClass + ' min-w-[200px] flex-1'} placeholder="Commentaire (optionnel)" value={comments[`o${r.order_number}`] ?? ''}
              onChange={(e) => setComments({ ...comments, [`o${r.order_number}`]: e.target.value })} />
            <Button onClick={() => void decideRequest(r.order_number, true)}>Exclure</Button>
            <Button variant="ghost" onClick={() => void decideRequest(r.order_number, false)}>Garder dans le périmètre</Button>
          </div>
        </Card>
      ))}
      {requests.length === 0 && <Notice>Aucune demande d’exclusion en attente.</Notice>}
    </div>
  )
}

interface TraceRow {
  entry_id: number; occurred_at: string; actor_user_id: string | null; actor_email: string | null; action: string
  category: string; entity: string; entity_id: string; summary: string; payload: unknown; highlighted: boolean; highlight_note: string | null
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c))

/** Traçabilité : toutes les entrées, catégorisées, filtrables, avec surbrillance et exports PDF séparés. */
function TraceSection() {
  const today = new Date()
  const monthAgo = new Date(Date.now() - 30 * 86400000)
  const [from, setFrom] = useState(monthAgo.toISOString().slice(0, 10))
  const [to, setTo] = useState(today.toISOString().slice(0, 10))
  const [user, setUser] = useState('')
  const [category, setCategory] = useState('')
  const [onlyErrors, setOnlyErrors] = useState(false)
  const [onlyHighlighted, setOnlyHighlighted] = useState(false)
  const [rows, setRows] = useState<TraceRow[]>([])
  const [users, setUsers] = useState<{ user_id: string; email: string | null }[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = async () => {
    setLoading(true); setErr(null)
    const { data, error } = await supabase.rpc('traceability', {
      p_from: new Date(from).toISOString(),
      p_to: new Date(new Date(to).getTime() + 86400000).toISOString(),
      p_user: user || null, p_category: null, p_only_errors: onlyErrors,
    })
    setLoading(false)
    if (error) { setErr(error.message); return }
    setRows((data ?? []) as TraceRow[])
  }
  useEffect(() => {
    void (async () => {
      const { data } = await supabase.from('profiles').select('user_id,email').order('email')
      setUsers((data ?? []) as { user_id: string; email: string | null }[])
    })()
    void load()
  // Chargement unique au montage : `load` ne lit que des états de cette section.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const categories = [...new Set(rows.map((r) => r.category))].sort()
  const visible = rows.filter((r) => (!category || r.category === category) && (!onlyHighlighted || r.highlighted))
  // Pages de 50 lignes ; retour à la première page dès qu'un filtre ou une recherche change
  const TRACE_PAGE = 50
  const [page, setPage] = useState(0)
  useEffect(() => { setPage(0) }, [rows, category, onlyHighlighted])
  const pageCount = Math.max(1, Math.ceil(visible.length / TRACE_PAGE))
  const current = Math.min(page, pageCount - 1)
  const pageRows = visible.slice(current * TRACE_PAGE, current * TRACE_PAGE + TRACE_PAGE)

  const toggleHighlight = async (r: TraceRow) => {
    const note = r.highlighted ? null : window.prompt('Note pour l’examen ultérieur (optionnel) :') ?? ''
    if (!r.highlighted && note === null) return
    const { error } = await supabase.rpc('set_trace_highlight', { p_entry: r.entry_id, p_on: !r.highlighted, p_note: note })
    if (error) setErr(error.message); else void load()
  }

  const printPdf = (title: string, list: TraceRow[]) => {
    const w = window.open('', '_blank')
    if (!w) { setErr('Autorisez les fenêtres pop-up pour exporter le PDF.'); return }
    const body = list.map((r) => `<tr class="${r.highlighted ? 'hl' : ''}">
      <td>${esc(new Date(r.occurred_at).toLocaleString('fr-FR'))}</td><td>${esc(r.actor_email ?? '—')}</td>
      <td>${esc(r.category)}</td><td>${esc(r.action)}</td><td>${esc(r.summary)}</td>
      <td>${r.highlighted ? esc('⚑ ' + (r.highlight_note ?? '')) : ''}</td></tr>`).join('')
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>body{font-family:Arial,sans-serif;font-size:11px;margin:16px}h1{font-size:16px}
      table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px;text-align:left;vertical-align:top}
      th{background:#eee}tr.hl td{background:#fff3c4}</style></head><body>
      <h1>${esc(title)}</h1><p>Période : ${esc(from)} au ${esc(to)} · ${list.length} entrée(s) · généré le ${esc(new Date().toLocaleString('fr-FR'))}</p>
      <table><thead><tr><th>Date</th><th>Utilisateur</th><th>Catégorie</th><th>Action</th><th>Détail</th><th>Surbrillance</th></tr></thead>
      <tbody>${body}</tbody></table></body></html>`)
    w.document.close()
    w.focus(); w.print()
  }

  const isCommandes = (r: TraceRow) => r.category.startsWith('Nature') || ['Suivi des plans', 'Périmètre', 'Erreurs'].includes(r.category)
  const isConnexionsAjouts = (r: TraceRow) => ['Connexions', 'Imports', 'Référentiel'].includes(r.category)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div><label className="mb-1 block text-xs text-muted-foreground">Du</label><input type="date" className={fieldClass} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="mb-1 block text-xs text-muted-foreground">Au</label><input type="date" className={fieldClass} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Utilisateur</label>
          <select className={fieldClass} value={user} onChange={(e) => setUser(e.target.value)}>
            <option value="">Tous</option>
            {users.map((u) => <option key={u.user_id} value={u.user_id}>{u.email ?? u.user_id}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Catégorie</label>
          <select className={fieldClass} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Toutes</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />Erreurs seulement</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyHighlighted} onChange={(e) => setOnlyHighlighted(e.target.checked)} />Surbrillance seulement</label>
        <Button variant="ghost" onClick={() => void load()} disabled={loading}>{loading ? 'Chargement…' : 'Appliquer'}</Button>
        <span className="flex-1" />
        <Button variant="ghost" onClick={() => printPdf('Activité sur les commandes', visible.filter(isCommandes))}>PDF : activité commandes</Button>
        <Button variant="ghost" onClick={() => printPdf('Connexions et ajouts', visible.filter(isConnexionsAjouts))}>PDF : connexions et ajouts</Button>
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Utilisateur</th><th className="px-3 py-2">Catégorie</th><th className="px-3 py-2">Action</th><th className="px-3 py-2">Détail</th><th className="px-3 py-2" /></tr>
          </thead>
          <tbody>
            {pageRows.map((r) => (
              <tr key={r.entry_id} className={`border-t border-border align-top ${r.highlighted ? 'bg-amber-50' : ''} ${r.action === 'ERROR' ? 'text-red-700' : ''}`}>
                <td className="px-3 py-2 whitespace-nowrap">{new Date(r.occurred_at).toLocaleString('fr-FR')}</td>
                <td className="px-3 py-2">{r.actor_email ?? '—'}</td>
                <td className="px-3 py-2"><Badge>{r.category}</Badge></td>
                <td className="px-3 py-2 font-mono text-xs">{r.action}</td>
                <td className="px-3 py-2">{r.summary}{r.highlight_note && <div className="text-xs text-amber-800">⚑ {r.highlight_note}</div>}</td>
                <td className="px-3 py-2 text-right"><Button variant="ghost" onClick={() => void toggleHighlight(r)}>{r.highlighted ? 'Retirer' : 'Surligner'}</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length > TRACE_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border p-3 text-xs text-muted-foreground">
            <span>Lignes {current * TRACE_PAGE + 1} à {Math.min((current + 1) * TRACE_PAGE, visible.length)} sur {visible.length}</span>
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0}>Précédent</Button>
              <span>Page {current + 1} / {pageCount}</span>
              <Button variant="ghost" onClick={() => setPage(Math.min(pageCount - 1, current + 1))} disabled={current >= pageCount - 1}>Suivant</Button>
            </div>
          </div>
        )}
        {!loading && visible.length === 0 && <p className="p-3 text-sm text-muted-foreground">Aucune entrée sur cette sélection.</p>}
      </div>
    </div>
  )
}

function ScopeSection() {
  const [values, setValues] = useState('GT, GE, CP')
  const [current, setCurrent] = useState<string[]>([])
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.from('scope_rules').select('values,mode,active').eq('active', true)
      if (error) { setErr(error.message); return }
      const inc = (data ?? []).filter((r: { mode: string }) => r.mode === 'INCLUDE').flatMap((r: { values: string[] }) => r.values)
      setCurrent(inc)
      if (inc.length) setValues(inc.join(', '))
    })()
  }, [])

  const save = async () => {
    setErr(null); setMsg(null)
    const list = values.split(',').map((v) => v.trim().toUpperCase()).filter(Boolean)
    const { data, error } = await supabase.rpc('set_scope_rules', { p_rules: [{ mode: 'INCLUDE', values: list }] })
    if (error) setErr(error.message)
    else { setCurrent(list); setMsg(`Périmètre enregistré : ${data} commande(s) recalculée(s).`) }
  }

  return (
    <Card className="max-w-xl space-y-3">
      <h2 className="font-semibold">Périmètre (codes NAAC inclus)</h2>
      <p className="text-sm text-muted-foreground">Les commandes dont le code NAAC n’est pas listé passent hors périmètre. Une commande sortie à la main n’est jamais recalculée.</p>
      <input className={fieldClass} value={values} onChange={(e) => setValues(e.target.value)} />
      <p className="text-xs text-muted-foreground">Actuellement : {current.length ? current.join(', ') : 'aucune règle (tout est dans le périmètre)'}</p>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <Button onClick={() => void save()}>Enregistrer le périmètre</Button>
    </Card>
  )
}

function ReferentielSection({ userId }: { userId: string }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [last, setLast] = useState<Awaited<ReturnType<typeof lastReferentielLoad>> | undefined>(undefined)

  const refreshLast = () => { lastReferentielLoad().then(setLast).catch((e) => setErr(errMsg(e))) }
  useEffect(() => { refreshLast() }, [])

  const run = async (task: () => Promise<string>) => {
    setBusy(true); setErr(null); setMsg(null)
    try {
      setMsg(await task())
      await getReferentiel(true)
      refreshLast()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  const exportRef = () => run(async () => {
    const data = await exportReferentiel()
    downloadJson(`referentiel_${new Date().toISOString().slice(0, 10)}.json`, data)
    return `Référentiel exporté (${data.lots.length} lots, ${data.risks.length} risques, ${data.measures.length} mesures, ${data.natures.length} natures).`
  })

  const importFile = async (file: File) => {
    await run(async () => {
      const data = checkReferentielFile(JSON.parse(await file.text()))
      return `Fichier « ${file.name} » : ${await importReferentielV4(userId, data)}`
    })
  }

  return (
    <Card className="max-w-xl space-y-4">
      <div>
        <h2 className="font-semibold">Référentiel</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {last === undefined ? 'Chargement de la date…' : last
            ? <>Dernier chargement : <strong>{new Date(last.created_at).toLocaleString('fr-FR')}</strong> · version « {last.label} »{last.by ? ` · par ${last.by}` : ''}</>
            : 'Jamais chargé dans la base.'}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        Charger lit le référentiel intégré à l’application (lots, risques, mesures, natures, vocabulaire, alertes).
        Relançable sans doublon ; les décisions déjà prises sur les alertes sont conservées.
        Importer accepte un fichier au même format ; Exporter télécharge le référentiel actuel de la base.
      </p>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void run(async () => importReferentielV4(userId))} disabled={busy}>{busy ? 'En cours…' : 'Charger le référentiel intégré'}</Button>
        <Button variant="ghost" onClick={() => void exportRef()} disabled={busy}>Exporter</Button>
        <label className={`inline-flex h-10 cursor-pointer items-center rounded-full bg-card px-5 text-sm font-medium shadow-sm hover:bg-muted ${busy ? 'pointer-events-none opacity-50' : ''}`}>
          Importer un fichier
          <input type="file" accept="application/json,.json" className="sr-only" disabled={busy}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f) }} />
        </label>
      </div>
    </Card>
  )
}

const FILE_NAME_DEFAULT = '{entreprise}_{commande}_{secteur}_Plan de prévention'

/** Modèle de nom des fichiers PDF exportés (variables : {entreprise}, {commande}, {secteur}). */
function FileNameSection() {
  const [template, setTemplate] = useState(FILE_NAME_DEFAULT)
  const [zipTemplate, setZipTemplate] = useState(DEFAULT_ZIP_NAME_TEMPLATE)
  const [zipMsg, setZipMsg] = useState<string | null>(null)
  const [zipBusy, setZipBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void supabase.rpc('app_setting_get', { p_key: 'file_name_template' }).then(({ data, error }) => {
      if (error) setErr(error.message)
      else if (typeof data === 'string' && data.trim()) setTemplate(data)
    })
    void supabase.rpc('app_setting_get', { p_key: 'zip_name_template' }).then(({ data }) => {
      if (typeof data === 'string' && data.trim()) setZipTemplate(data)
    })
  }, [])

  const saveZip = async () => {
    setZipBusy(true); setErr(null); setZipMsg(null)
    const { error } = await supabase.rpc('app_setting_set', { p_key: 'zip_name_template', p_value: zipTemplate })
    setZipBusy(false)
    if (error) setErr(error.message); else setZipMsg('Modèle du ZIP enregistré. Il s’applique aux prochains téléchargements.')
  }

  const save = async () => {
    setBusy(true); setErr(null); setMsg(null)
    const { error } = await supabase.rpc('app_setting_set', { p_key: 'file_name_template', p_value: template })
    setBusy(false)
    if (error) setErr(error.message); else setMsg('Modèle enregistré. Il s’applique aux prochains exports.')
  }

  const example = template
    .split('{entreprise}').join('SERRURIER TEST')
    .split('{commande}').join('5132550')
    .split('{secteur}').join('S11') + '.pdf'

  return (
    <Card>
      <h2 className="mb-2 font-semibold">Nom des fichiers de fiches</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Variables : <code>{'{entreprise}'}</code> (nom, ou numéro si le nom est absent), <code>{'{commande}'}</code>, <code>{'{secteur}'}</code>.
      </p>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <div className="space-y-2">
        <input className={fieldClass} value={template} onChange={(e) => setTemplate(e.target.value)} />
        <p className="text-xs text-muted-foreground">Exemple : {example}</p>
        <Button onClick={() => void save()} disabled={busy || !template.trim()}>Enregistrer le modèle</Button>
      </div>

      <div className="mt-6 border-t border-border pt-4">
        <h3 className="mb-2 font-semibold">Nom du ZIP des fiches</h3>
        <p className="mb-3 text-sm text-muted-foreground">
          Variables : <code>{'{entreprise}'}</code> (entreprise commune, sinon « Plusieurs entreprises »), <code>{'{nombre}'}</code> (nombre de fiches), <code>{'{secteur}'}</code>.
        </p>
        {zipMsg && <Notice tone="ok">{zipMsg}</Notice>}
        <div className="space-y-2">
          <input className={fieldClass} value={zipTemplate} onChange={(e) => setZipTemplate(e.target.value)} />
          <p className="text-xs text-muted-foreground">Exemple : {zipTemplate.split('{entreprise}').join('SERRURIER TEST').split('{nombre}').join('3').split('{secteur}').join('S11')}.zip</p>
          <Button onClick={() => void saveZip()} disabled={zipBusy || !zipTemplate.trim()}>Enregistrer le modèle du ZIP</Button>
        </div>
      </div>
    </Card>
  )
}

/** Commandes d'un utilisateur : les siennes par défaut, ou toutes celles de ses secteurs. */
function UserOrders({ user }: { user: Profile }) {
  const [sectorWide, setSectorWide] = useState(!user.operator_code)
  const [rows, setRows] = useState<OrderRow[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const sectorsKey = user.sector_codes.join(',')

  useEffect(() => {
    setRows(null); setErr(null)
    if (sectorWide && user.sector_codes.length === 0) { setRows([]); return }
    if (!sectorWide && !user.operator_code) { setRows([]); return }
    const base = supabase.from('orders')
      .select('order_number,order_date,address,address_manual,city,sector_code,operator_code,plan_status,scope_status')
      .is('trashed_at', null).order('order_date', { ascending: false }).limit(300)
    const query = sectorWide ? base.in('sector_code', user.sector_codes) : base.eq('operator_code', user.operator_code ?? '')
    void query.then(({ data, error }) => {
      if (error) setErr(error.message); else setRows((data ?? []) as OrderRow[])
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.user_id, user.operator_code, sectorsKey, sectorWide])

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {sectorWide ? `Toutes les commandes du secteur ${user.sector_codes.join(', ') || '—'}` : `Commandes de ${user.email ?? 'cet utilisateur'} (code ${user.operator_code ?? '—'})`}
          {rows && <span className="ml-2 text-xs text-muted-foreground">{rows.length} affichée(s){rows.length >= 300 ? ' (300 maximum)' : ''}</span>}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={sectorWide} onChange={(e) => setSectorWide(e.target.checked)} />
          Toutes les commandes de son secteur
        </label>
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      {!err && !rows && <p className="text-sm text-muted-foreground">Chargement…</p>}
      {rows && rows.length === 0 && <p className="text-sm text-muted-foreground">Aucune commande.</p>}
      {rows && rows.length > 0 && (
        <div className="max-h-[50vh] overflow-auto rounded-md border border-border bg-card">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
              <tr><th className="px-2 py-1.5">Commande</th><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Adresse</th><th className="px-2 py-1.5">Secteur</th><th className="px-2 py-1.5">Chargé</th><th className="px-2 py-1.5">Statut</th></tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.order_number} className="border-t border-border">
                  <td className="px-2 py-1 font-mono">{o.order_number}</td>
                  <td className="px-2 py-1">{o.order_date ?? '—'}</td>
                  <td className="px-2 py-1">{[addressOf(o), o.city].filter(Boolean).join(', ') || '—'}</td>
                  <td className="px-2 py-1">{o.sector_code ?? '—'}</td>
                  <td className="px-2 py-1">{o.operator_code ?? '—'}</td>
                  <td className="px-2 py-1">{o.scope_status === 'OUT_OF_SCOPE' ? 'Hors périmètre' : o.plan_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function UsersSection() {
  const [users, setUsers] = useState<Profile[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async () => {
    const { data, error } = await supabase.from('profiles').select('*').order('email')
    if (error) setErr(error.message); else setUsers((data ?? []) as Profile[])
  }
  useEffect(() => { void load() }, [])

  const patch = (id: string, p: Partial<Profile>) => setUsers(users.map((u) => (u.user_id === id ? { ...u, ...p } : u)))

  /** Hors service : compte masqué de cette vue et de la vue commandes ; son accès reste ouvert. */
  const [showOut, setShowOut] = useState(false)
  const [openUser, setOpenUser] = useState<string | null>(null)
  const outCount = users.filter((u) => u.in_service === false).length
  const visibleUsers = users.filter((u) => showOut || u.in_service !== false)
  const serviceChange = async (u: Profile) => {
    const next = u.in_service === false
    if (!next && !window.confirm(`Sortir ${u.email ?? 'cet utilisateur'} du service ? Ses commandes seront masquées de votre vue. Son accès reste ouvert.`)) return
    setErr(null); setMsg(null)
    const { error } = await supabase.rpc('set_in_service', { p_user_id: u.user_id, p_value: next })
    if (error) setErr(error.message)
    else { patch(u.user_id, { in_service: next }); setMsg(`${u.email ?? 'Compte'} ${next ? 'remis en service' : 'sorti du service'}.`) }
  }

  const { session } = useAuth()
  const [identityFor, setIdentityFor] = useState<string | null>(null)
  const canImpersonate = (u: Profile) => !!session && u.user_id !== session.user.id && u.is_active && u.role !== 'SUPER_ADMIN'
  const impersonate = async (u: Profile) => {
    if (!session) return
    if (!window.confirm(`Vous allez vous connecter à la place de ${u.email ?? 'cet utilisateur'}. Votre session actuelle sera fermée et l’opération est journalisée. Continuer ?`)) return
    setErr(null); setMsg(null)
    try {
      await startImpersonation({ user_id: u.user_id, email: u.email }, { id: session.user.id, email: session.user.email ?? null })
    } catch (e) { setErr(errMsg(e)) }
  }

  const save = async (u: Profile) => {
    setErr(null); setMsg(null)
    const { error } = await supabase.rpc('admin_set_profile', {
      p_user_id: u.user_id, p_role: u.role, p_operator_code: u.operator_code || null,
      p_sector_codes: u.sector_codes, p_is_active: u.is_active,
    })
    if (error) setErr(error.message); else setMsg(`Profil de ${u.email ?? u.user_id} enregistré.`)
  }

  const blank = { email: '', role: 'CHARGE_OPERATIONS' as Role, operator: '', sectors: 'S11' }
  const [draft, setDraft] = useState(blank)
  const [inviting, setInviting] = useState(false)
  const [invite, setInvite] = useState<{ email: string; link: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const createInvite = async () => {
    setErr(null); setMsg(null); setInvite(null); setCopied(false)
    setInviting(true)
    try {
      const { data, error } = await supabase.functions.invoke('invite-user', {
        body: {
          email: draft.email, role: draft.role, operator_code: draft.operator || null,
          sector_codes: draft.sectors.split(',').map((s) => s.trim()).filter(Boolean),
        },
      })
      if (error) {
        const body = await (error as { context?: Response }).context?.json?.().catch(() => null) as { error?: string } | null
        throw new Error(body?.error ?? error.message)
      }
      const res = data as { email: string; link: string }
      setInvite({ email: res.email, link: res.link })
      setDraft(blank)
      await load()
    } catch (e) { setErr(errMsg(e)) } finally { setInviting(false) }
  }

  /** Compte jamais configuré uniquement (le serveur refuse les autres) : nouveau lien ou suppression. */
  const manageUser = async (u: Profile, action: 'new_link' | 'delete') => {
    if (action === 'delete' && !window.confirm(`Supprimer définitivement le compte ${u.email ?? ''} ? Il n’a pas encore été configuré.`)) return
    setErr(null); setMsg(null); setInvite(null); setCopied(false)
    try {
      const { data, error } = await supabase.functions.invoke('manage-user', {
        body: { action, user_id: u.user_id },
      })
      if (error) {
        const body = await (error as { context?: Response }).context?.json?.().catch(() => null) as { error?: string } | null
        throw new Error(body?.error ?? error.message)
      }
      if (action === 'new_link') {
        const res = data as { email: string; link: string }
        setInvite({ email: res.email, link: res.link })
      } else {
        setMsg(`Compte ${u.email ?? ''} supprimé.`)
        await load()
      }
    } catch (e) { setErr(errMsg(e)) }
  }

  const copyLink = async () => {
    if (!invite) return
    try { await navigator.clipboard.writeText(invite.link); setCopied(true) } catch { setCopied(false) }
  }

  return (
    <div className="space-y-3">
      <h2 className="font-semibold">Utilisateurs et droits</h2>
      {identityFor && <ProfileDialog userId={identityFor} isSelf={identityFor === session?.user.id} onClose={() => setIdentityFor(null)} />}
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">Inviter un utilisateur</h3>
          <p className="text-xs text-muted-foreground">
            Le compte est créé, puis un lien à envoyer est généré. La personne l’ouvre, choisit son mot de passe et complète son identité (nom, prénom, téléphone, e-mail).
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">E-mail</label>
            <input className={fieldClass} type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Rôle</label>
            <select className={fieldClass} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Role, operator: e.target.value === 'ASSISTANT' ? '' : draft.operator })}>
              <option value="SUPER_ADMIN">Super Admin</option>
              <option value="RESPONSABLE">Responsable</option>
              <option value="CHARGE_OPERATIONS">Chargé d’opérations</option>
              <option value="ASSISTANT">Assistant</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Code chargé (UTIC)</label>
            <input className={fieldClass} value={draft.operator} onChange={(e) => setDraft({ ...draft, operator: e.target.value })} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Secteurs (séparés par des virgules)</label>
            <input className={fieldClass} value={draft.sectors} onChange={(e) => setDraft({ ...draft, sectors: e.target.value })} />
          </div>
        </div>
        <Button onClick={() => void createInvite()} disabled={inviting || !draft.email.trim()}>
          {inviting ? 'Création…' : 'Créer le compte et générer le lien'}
        </Button>
        {invite && (
          <div className="space-y-2 rounded-md border border-emerald-300 bg-emerald-50 p-3">
            <p className="text-sm font-semibold">Lien d’invitation pour {invite.email}</p>
            <div className="flex flex-wrap gap-2">
              <input readOnly className={`${fieldClass} min-w-[260px] flex-1 font-mono text-xs`} value={invite.link} onFocus={(e) => e.target.select()} />
              <Button variant="ghost" onClick={() => void copyLink()}>{copied ? 'Copié' : 'Copier le lien'}</Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Ce lien est valable une durée limitée (environ une heure) et ne sert qu’une fois. Si la personne ne l’utilise pas à temps, générez-en un nouveau.
            </p>
          </div>
        )}
      </div>
      <Folded title={`Utilisateurs inscrits (${visibleUsers.length})`} hint="Droits, code chargé et secteurs de chaque compte, modifiables.">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Les comptes existants apparaissent ci-dessous ; leur profil peut être modifié à tout moment.</p>
        {outCount > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showOut} onChange={(e) => setShowOut(e.target.checked)} />
            Afficher les hors service ({outCount})
          </label>
        )}
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left text-xs text-muted-foreground">
            <tr><th className="px-3 py-2">E-mail</th><th className="px-3 py-2">Rôle</th><th className="px-3 py-2">Code chargé</th><th className="px-3 py-2">Secteurs</th><th className="px-3 py-2">Actif</th><th className="px-3 py-2" /></tr>
          </thead>
          <tbody>
            {visibleUsers.map((u) => (
              <Fragment key={u.user_id}>
              <tr className={`border-t border-border ${u.in_service === false ? 'opacity-60' : ''}`}>
                <td className="px-3 py-2">{u.email ?? '—'}{u.in_service === false && <span className="ml-2 text-xs text-muted-foreground">(hors service)</span>}</td>
                <td className="px-3 py-2">
                  <select className={fieldClass} value={u.role} onChange={(e) => patch(u.user_id, e.target.value === 'ASSISTANT' ? { role: 'ASSISTANT', operator_code: null } : { role: e.target.value as Role })}>
                    <option value="SUPER_ADMIN">Super Admin</option>
                    <option value="RESPONSABLE">Responsable</option>
                    <option value="CHARGE_OPERATIONS">Chargé d’opérations</option>
                    <option value="ASSISTANT">Assistant</option>
                  </select>
                </td>
                <td className="px-3 py-2"><input className={fieldClass} value={u.operator_code ?? ''} onChange={(e) => patch(u.user_id, { operator_code: e.target.value })} /></td>
                <td className="px-3 py-2"><input className={fieldClass} value={u.sector_codes.join(', ')} onChange={(e) => patch(u.user_id, { sector_codes: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></td>
                <td className="px-3 py-2"><input type="checkbox" checked={u.is_active} onChange={(e) => patch(u.user_id, { is_active: e.target.checked })} /></td>
                <td className="px-3 py-2 text-right whitespace-nowrap">
                  <Button variant="ghost" onClick={() => void impersonate(u)}
                    disabled={!canImpersonate(u)} title={canImpersonate(u) ? '' : 'Indisponible pour ce compte'}>Se connecter en tant que</Button>
                  <Button variant="ghost" onClick={() => setIdentityFor(u.user_id)} className="ml-2">Identité</Button>
                  <Button variant="ghost" onClick={() => setOpenUser(openUser === u.user_id ? null : u.user_id)} className="ml-2">Commandes</Button>
                  <Button variant="ghost" onClick={() => void serviceChange(u)} className="ml-2">{u.in_service === false ? 'Remettre en service' : 'Sortir du service'}</Button>
                  <Button onClick={() => void save(u)} className="ml-2">Enregistrer</Button>
                  <Button variant="ghost" onClick={() => void manageUser(u, 'new_link')} className="ml-2"
                    title="Pour un compte jamais configuré : génère un nouveau lien de configuration">Nouveau lien</Button>
                  <Button variant="ghost" onClick={() => void manageUser(u, 'delete')} className="ml-2"
                    title="Pour un compte jamais configuré uniquement">Supprimer</Button>
                </td>
              </tr>
              {openUser === u.user_id && (
                <tr className="border-t border-border bg-muted/30">
                  <td colSpan={6} className="px-3 py-3"><UserOrders user={u} /></td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      </Folded>
    </div>
  )
}
