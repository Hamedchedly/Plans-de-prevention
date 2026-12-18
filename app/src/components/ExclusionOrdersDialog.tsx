import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { getReferentiel, type Referentiel } from '../lib/refdata'
import { buildSuggestion } from '../lib/natureSuggest'
import { fetchOrderLots } from '../lib/orderLots'
import { downloadCsv } from '../lib/corbeille'
import type { OrderRow } from '../lib/types'
import { Button, Notice, errMsg, fieldClass } from './ui'

export type ExclusionCategory = 'A_EXCLURE' | 'DEJA_EXCLUES' | 'AVEC_PLAN' | 'A_REINTEGRER'

const CATEGORY_LABEL: Record<ExclusionCategory, string> = {
  A_EXCLURE: 'À exclure',
  DEJA_EXCLUES: 'Déjà exclues',
  AVEC_PLAN: 'Avec plan (laissées en place)',
  A_REINTEGRER: 'À réintégrer',
}

const PLAN_LABEL: Record<string, string> = {
  NON_QUALIFIEE: 'Sans plan', A_ENVOYER: 'À envoyer', ENVOYE_MANUELLEMENT: 'Envoyée manuellement',
  EN_ATTENTE_RETOUR: 'En attente de retour', SIGNEE: 'Signée', ARCHIVEE: 'Archivée',
}

type SortKey = 'order_date' | 'order_number' | 'company' | 'operator' | 'lot' | 'nature' | 'description' | 'plan'
type Row = OrderRow & { company: string; lotCodes: number[]; lotText: string }

const PAGE = 1000

async function fetchRows(rule: number | null, category: ExclusionCategory): Promise<OrderRow[]> {
  const out: OrderRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.rpc('exclusion_rule_orders', { p_rule: rule, p_category: category }).range(from, from + PAGE - 1)
    if (error) throw error
    const page = (data ?? []) as OrderRow[]
    out.push(...page)
    if (page.length < PAGE) return out
  }
}

async function fetchCompanyNames(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < codes.length; i += 300) {
    const { data } = await supabase.from('companies').select('isis_code,name').in('isis_code', codes.slice(i, i + 300))
    for (const c of (data ?? []) as { isis_code: string; name: string | null }[]) out.set(c.isis_code, c.name ?? c.isis_code)
  }
  return out
}

/** Fenêtre de contrôle : commandes derrière un chiffre de l'aperçu, avec filtres, tri, sélection et actions. */
export default function ExclusionOrdersDialog({ rule, ruleLabel, category, onClose, onChanged }: {
  rule: number | null
  ruleLabel: string
  category: ExclusionCategory
  onClose: () => void
  onChanged: () => void
}) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [q, setQ] = useState('')
  const [company, setCompany] = useState('')
  const [lot, setLot] = useState('')
  const [operator, setOperator] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'order_date', dir: -1 })
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setRows(null); setErr(null)
    void (async () => {
      try {
        const [orders, ref] = await Promise.all([fetchRows(rule, category), getReferentiel()])
        const planned = orders.filter((o) => o.plan_status !== 'NON_QUALIFIEE').map((o) => o.order_number)
        const [names, saved] = await Promise.all([
          fetchCompanyNames([...new Set(orders.map((o) => o.isis_code).filter((c): c is string => !!c))]),
          planned.length ? fetchOrderLots(planned).catch(() => new Map<string, number[]>()) : Promise.resolve(new Map<string, number[]>()),
        ])
        if (!alive) return
        setRows(orders.map((o) => toRow(o, ref, names, saved)))
      } catch (e) { if (alive) setErr(errMsg(e)) }
    })()
    return () => { alive = false }
  }, [rule, category, reload])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const options = useMemo(() => {
    const companies = new Map<string, string>(); const lots = new Map<string, string>(); const ops = new Set<string>()
    for (const r of rows ?? []) {
      if (r.isis_code) companies.set(r.isis_code, r.company)
      r.lotText.split(' · ').filter(Boolean).forEach((l) => lots.set(l, l))
      ops.add(r.operator_code ?? '')
    }
    return {
      companies: [...companies].sort((a, b) => a[1].localeCompare(b[1], 'fr')),
      lots: [...lots.keys()].sort((a, b) => a.localeCompare(b, 'fr')),
      operators: [...ops].sort(),
    }
  }, [rows])

  const visible = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    const list = (rows ?? []).filter((r) => {
      if (company && r.isis_code !== company) return false
      if (lot && !r.lotText.split(' · ').includes(lot)) return false
      if (operator !== '' && (r.operator_code ?? '') !== operator) return false
      if (!terms.length) return true
      const hay = [r.order_number, r.company, r.nature_text, r.description, r.city, r.address, r.operator_code, r.lotText].filter(Boolean).join(' ').toLowerCase()
      return terms.every((t) => hay.includes(t))
    })
    const val = (r: Row): string => ({
      order_date: r.order_date ?? '', order_number: r.order_number, company: r.company, operator: r.operator_code ?? '',
      lot: r.lotText, nature: r.nature_text ?? '', description: r.description ?? '', plan: PLAN_LABEL[r.plan_status] ?? r.plan_status,
    }[sort.key])
    return [...list].sort((a, b) => val(a).localeCompare(val(b), 'fr', { numeric: true }) * sort.dir)
  }, [rows, q, company, lot, operator, sort])

  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected.has(r.order_number))
  const toggleAll = () => {
    const next = new Set(selected)
    if (allVisibleSelected) visible.forEach((r) => next.delete(r.order_number))
    else visible.forEach((r) => next.add(r.order_number))
    setSelected(next)
  }
  const toggle = (n: string) => {
    const next = new Set(selected)
    if (next.has(n)) next.delete(n); else next.add(n)
    setSelected(next)
  }

  const act = async (action: 'EXCLURE' | 'GARDER') => {
    setBusy(true); setErr(null); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('exclusion_orders_action', { p_rule: rule, p_orders: [...selected], p_action: action })
      if (error) throw error
      setMsg(action === 'EXCLURE'
        ? `${data as number} commande(s) passée(s) hors périmètre.`
        : `${data as number} commande(s) gardée(s) dans le périmètre (forcées à la main).`)
      setSelected(new Set())
      setReload((v) => v + 1)
      onChanged()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  const exportCsv = () => downloadCsv(`controle-exclusion-${category.toLowerCase()}.csv`, visible.map((r) => ({
    Commande: r.order_number, Date: r.order_date ?? '', Entreprise: r.company, 'Chargé': r.operator_code ?? '', Lot: r.lotText,
    Nature: r.nature_text ?? '', Descriptif: r.description ?? '', Plan: PLAN_LABEL[r.plan_status] ?? r.plan_status,
  })))

  const head = (key: SortKey, label: string) => (
    <th className="px-2 py-2 font-medium">
      <button type="button" className="hover:underline" onClick={() => setSort({ key, dir: sort.key === key ? (sort.dir === 1 ? -1 : 1) : 1 })}>
        {label}{sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  )

  const canExclude = category === 'A_EXCLURE' && rule != null
  const canKeep = category === 'A_EXCLURE' || category === 'DEJA_EXCLUES'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Contrôle des commandes">
      <div className="flex max-h-[92vh] w-full max-w-7xl flex-col gap-3 rounded-[1.75rem] bg-card p-5 shadow-xl">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">{CATEGORY_LABEL[category]} · {ruleLabel}</h2>
            <p className="text-xs text-muted-foreground">
              {rows ? `${visible.length} affichée(s) sur ${rows.length} · ${selected.size} sélectionnée(s)` : 'Chargement…'}
            </p>
          </div>
          <Button variant="ghost" onClick={onClose}>Fermer</Button>
        </div>
        {err && <Notice tone="error">{err}</Notice>}
        {msg && <Notice tone="ok">{msg}</Notice>}

        <div className="flex flex-wrap items-end gap-2">
          <input className={`${fieldClass} min-w-48 flex-1`} placeholder="Rechercher (n°, adresse, nature, descriptif…)" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className={fieldClass} aria-label="Entreprise" value={company} onChange={(e) => setCompany(e.target.value)}>
            <option value="">Toutes les entreprises</option>
            {options.companies.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
          <select className={fieldClass} aria-label="Lot" value={lot} onChange={(e) => setLot(e.target.value)}>
            <option value="">Tous les lots</option>
            {options.lots.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
          <select className={fieldClass} aria-label="Chargé d'opérations" value={operator} onChange={(e) => setOperator(e.target.value)}>
            <option value="">Tous les chargés</option>
            {options.operators.map((o) => <option key={o || 'aucun'} value={o}>{o || 'Sans chargé'}</option>)}
          </select>
          {(q || company || lot || operator) && <Button variant="ghost" size="sm" onClick={() => { setQ(''); setCompany(''); setLot(''); setOperator('') }}>Effacer les filtres</Button>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={toggleAll} disabled={!visible.length}>
            {allVisibleSelected ? 'Désélectionner les affichées' : `Sélectionner les affichées (${visible.length})`}
          </Button>
          {canExclude && <Button variant="danger" size="sm" onClick={() => void act('EXCLURE')} disabled={busy || !selected.size}>Exclure la sélection ({selected.size})</Button>}
          {canKeep && <Button size="sm" onClick={() => void act('GARDER')} disabled={busy || !selected.size}>Garder dans le périmètre ({selected.size})</Button>}
          <Button variant="ghost" size="sm" onClick={exportCsv} disabled={!visible.length}>Exporter (CSV)</Button>
        </div>
        {category === 'AVEC_PLAN' && <p className="text-xs text-muted-foreground">Commandes avec un plan : elles ne sont jamais exclues par les règles. Liste pour information.</p>}
        {category === 'A_REINTEGRER' && <p className="text-xs text-muted-foreground">Commandes exclues dont la règle a été désactivée ou ne correspond plus : « Appliquer » les remet dans le périmètre.</p>}
        {canKeep && <p className="text-xs text-muted-foreground">« Garder dans le périmètre » force la commande à la main : les règles ne la toucheront plus. Réversible depuis la liste des commandes.</p>}

        <div className="min-h-0 flex-1 overflow-auto rounded-xl border">
          {!rows && !err && <p className="p-4 text-sm text-muted-foreground">Chargement des commandes…</p>}
          {rows && (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground">
                <tr>
                  <th className="px-2 py-2"><input type="checkbox" aria-label="Tout sélectionner" checked={allVisibleSelected} onChange={toggleAll} /></th>
                  {head('order_number', 'N°')}
                  {head('order_date', 'Date')}
                  {head('company', 'Entreprise')}
                  {head('operator', 'Chargé')}
                  {head('lot', 'Lot / corps d’état')}
                  {head('nature', 'Nature')}
                  {head('description', 'Descriptif')}
                  {head('plan', 'Plan')}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.order_number} className={`border-t align-top ${selected.has(r.order_number) ? 'bg-primary/5' : ''}`}>
                    <td className="px-2 py-1.5"><input type="checkbox" aria-label={`Sélectionner ${r.order_number}`} checked={selected.has(r.order_number)} onChange={() => toggle(r.order_number)} /></td>
                    <td className="px-2 py-1.5 font-mono">{r.order_number}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{r.order_date ? new Date(r.order_date).toLocaleDateString('fr-FR') : '—'}</td>
                    <td className="px-2 py-1.5">{r.company || '—'}</td>
                    <td className="px-2 py-1.5">{r.operator_code ?? '—'}</td>
                    <td className="px-2 py-1.5">{r.lotText || '—'}</td>
                    <td className="px-2 py-1.5">{r.nature_text ?? '—'}</td>
                    <td className="px-2 py-1.5 text-muted-foreground">{r.description ?? '—'}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{PLAN_LABEL[r.plan_status] ?? r.plan_status}</td>
                  </tr>
                ))}
                {visible.length === 0 && <tr><td colSpan={9} className="p-4 text-center text-muted-foreground">Aucune commande.</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}

function toRow(o: OrderRow, ref: Referentiel, names: Map<string, string>, saved: Map<string, number[]>): Row {
  const lotCodes = saved.get(o.order_number)?.length ? saved.get(o.order_number)! : buildSuggestion(o, ref).lots
  const lotName = new Map(ref.lots.map((l) => [l.code, l.name]))
  const lotText = lotCodes.map((c) => lotName.get(c) ?? `Lot ${c}`).join(' · ')
  return { ...o, company: o.isis_code ? (names.get(o.isis_code) ?? o.isis_code) : '', lotCodes, lotText }
}
