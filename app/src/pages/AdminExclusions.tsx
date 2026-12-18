import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Badge, Button, Card, Notice, errMsg, fieldClass } from '../components/ui'
import ExclusionOrdersDialog, { type ExclusionCategory } from '../components/ExclusionOrdersDialog'

export type ExclusionKind = 'ENTREPRISE' | 'MOT_CLE'

interface Rule { id: number; kind: ExclusionKind; value: string; motif: string | null; active: boolean; created_at: string }
interface Company { isis_code: string; name: string | null }
interface RulePreview { id: number; kind: ExclusionKind; value: string; motif: string | null; a_exclure: number; deja_exclues: number; avec_plan: number }
interface Preview { par_regle: RulePreview[]; a_reintegrer: number; exclues?: number; reintegrees?: number }

const TEXT: Record<ExclusionKind, { subtitle: string; add: string; valueLabel: string; motifPlaceholder: string }> = {
  ENTREPRISE: {
    subtitle: 'Entreprises avec un marché de base déjà couvert : leurs commandes sans plan passent hors périmètre.',
    add: 'Ajouter une entreprise',
    valueLabel: 'Entreprise',
    motifPlaceholder: 'Ex. marché de base 2026, plan annuel signé',
  },
  MOT_CLE: {
    subtitle: 'Commandes dont le libellé ou la description contient le mot-clé (PMR…) : celles sans plan passent hors périmètre.',
    add: 'Ajouter un mot-clé',
    valueLabel: 'Mot-clé',
    motifPlaceholder: 'Ex. adaptations PMR, couvertes par un plan cadre',
  },
}

/** Page de règles d'exclusion d'un type, avec l'aperçu et l'application de toutes les règles actives. */
export function ExclusionRulesSection({ kind }: { kind: ExclusionKind }) {
  const t = TEXT[kind]
  const [rules, setRules] = useState<Rule[]>([])
  const [companies, setCompanies] = useState<Company[]>([])
  const [value, setValue] = useState('')
  const [motif, setMotif] = useState('')
  const [companyQuery, setCompanyQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async () => {
    const { data, error } = await supabase.from('exclusion_rules').select('id,kind,value,motif,active,created_at').eq('kind', kind).order('value')
    if (error) { setErr(errMsg(error)); return }
    setRules((data ?? []) as Rule[])
  }

  useEffect(() => {
    void load()
    if (kind === 'ENTREPRISE') {
      void supabase.from('companies').select('isis_code,name').is('purged_at', null).order('name').then(({ data }) => setCompanies((data ?? []) as Company[]))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind])

  const companyName = useMemo(() => new Map(companies.map((c) => [c.isis_code, c.name ?? c.isis_code])), [companies])
  const companyMatches = useMemo(() => {
    const q = companyQuery.trim().toLowerCase()
    if (!q) return []
    return companies.filter((c) => (c.name ?? '').toLowerCase().includes(q) || c.isis_code.includes(q)).slice(0, 8)
  }, [companies, companyQuery])

  /** Entreprise retenue : celle cliquée, sinon la seule qui correspond à la saisie, sinon un nom ou un code exact. */
  const resolvedCompany = useMemo(() => {
    if (kind !== 'ENTREPRISE') return null
    if (value) return companies.find((c) => c.isis_code === value) ?? null
    const q = companyQuery.trim().toLowerCase()
    if (!q) return null
    const exact = companies.find((c) => c.isis_code === q || (c.name ?? '').toLowerCase() === q)
    if (exact) return exact
    return companyMatches.length === 1 ? companyMatches[0] : null
  }, [kind, value, companies, companyQuery, companyMatches])
  const valueToSave = kind === 'ENTREPRISE' ? (resolvedCompany?.isis_code ?? '') : value.trim()

  const label = (r: { kind: ExclusionKind; value: string }) =>
    r.kind === 'ENTREPRISE' ? `${companyName.get(r.value) ?? 'Entreprise'} (${r.value})` : `« ${r.value} »`

  const add = async () => {
    if (!valueToSave) return
    setBusy(true); setErr(null); setMsg(null)
    try {
      const { error } = await supabase.rpc('save_exclusion_rule', { p_kind: kind, p_value: valueToSave, p_motif: motif })
      if (error) throw error
      setMsg('Règle enregistrée. Lancez l’aperçu puis l’application pour mettre à jour les commandes.')
      setValue(''); setMotif(''); setCompanyQuery('')
      await load()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  const toggle = async (r: Rule) => {
    setBusy(true); setErr(null); setMsg(null)
    try {
      const { error } = await supabase.rpc('set_exclusion_rule_active', { p_id: r.id, p_active: !r.active })
      if (error) throw error
      await load()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}

      <Card className="space-y-3">
        <h2 className="font-semibold">{t.add}</h2>
        <div className="flex flex-wrap items-end gap-3">
          {kind === 'ENTREPRISE' ? (
            <div className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-muted-foreground">
              <label htmlFor="excl-company">{t.valueLabel}</label>
              <input id="excl-company" className={fieldClass} value={companyQuery} placeholder="Tapez un nom ou un code ISIS"
                onChange={(e) => { setCompanyQuery(e.target.value); setValue('') }} />
            </div>
          ) : (
            <label className="flex min-w-48 flex-col gap-1 text-xs text-muted-foreground">
              {t.valueLabel}
              <input className={fieldClass} value={value} placeholder="Ex. PMR" onChange={(e) => setValue(e.target.value)} />
            </label>
          )}
          <label className="flex min-w-64 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Motif (affiché dans l’historique)
            <input className={fieldClass} value={motif} placeholder={t.motifPlaceholder} onChange={(e) => setMotif(e.target.value)} />
          </label>
          <Button onClick={() => void add()} disabled={busy || !valueToSave}>Ajouter</Button>
        </div>
        {kind === 'ENTREPRISE' && companyQuery.trim() && (
          resolvedCompany ? (
            <p className="text-sm">Entreprise retenue : <strong>{resolvedCompany.name ?? '—'}</strong> <span className="text-muted-foreground">({resolvedCompany.isis_code})</span></p>
          ) : companyMatches.length === 0 ? (
            <p className="text-xs text-muted-foreground">Aucune entreprise ne correspond.</p>
          ) : (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">Plusieurs entreprises correspondent : cliquez sur la bonne.</p>
              <div className="flex flex-wrap gap-2">
                {companyMatches.map((c) => (
                  <Button key={c.isis_code} variant="ghost" size="sm"
                    onClick={() => { setValue(c.isis_code); setCompanyQuery(c.name ?? c.isis_code) }}>
                    {c.name ?? '—'} ({c.isis_code})
                  </Button>
                ))}
              </div>
            </div>
          )
        )}
        {kind === 'MOT_CLE' && (
          <p className="text-xs text-muted-foreground">La recherche ne tient pas compte des majuscules. « PMR » trouve aussi « EPMR » ou « Adapt PMR ».</p>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="font-semibold">Règles ({rules.length})</h2>
        {rules.length === 0 && <p className="text-sm text-muted-foreground">Aucune règle pour l’instant.</p>}
        <ul className="divide-y">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                <span className="font-medium">{label(r)}</span>
                {r.motif && <span className="text-muted-foreground"> · {r.motif}</span>}
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={r.active ? 'ok' : 'off'}>{r.active ? 'Active' : 'Désactivée'}</Badge>
                <Button variant="ghost" size="sm" onClick={() => void toggle(r)} disabled={busy}>{r.active ? 'Désactiver' : 'Réactiver'}</Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <ApplyExclusionsCard label={label} />
    </div>
  )
}

/** Aperçu puis application de toutes les règles actives (entreprises et mots-clés). */
function ApplyExclusionsCard({ label }: { label: (r: { kind: ExclusionKind; value: string }) => string }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [open, setOpen] = useState<{ rule: number | null; label: string; category: ExclusionCategory } | null>(null)

  const run = async (dryRun: boolean) => {
    setBusy(true); setErr(null); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('apply_exclusion_rules', { p_dry_run: dryRun })
      if (error) throw error
      const res = data as Preview
      if (dryRun) { setPreview(res); setConfirming(false) }
      else {
        setMsg(`${res.exclues ?? 0} commande(s) passée(s) hors périmètre, ${res.reintegrees ?? 0} réintégrée(s).`)
        setPreview(null); setConfirming(false)
      }
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  const total = preview ? preview.par_regle.reduce((s, r) => s + r.a_exclure, 0) : 0
  const changes = total + (preview?.a_reintegrer ?? 0)

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-semibold">Appliquer les règles</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Rien ne se fait automatiquement : lancez l’aperçu, puis appliquez. Toutes les règles actives sont prises en compte
          (entreprises et mots-clés). Seules les commandes sans plan sont exclues ; les commandes forcées à la main ne bougent pas.
          Une règle désactivée réintègre ses commandes à la prochaine application.
        </p>
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <Button variant="ghost" onClick={() => void run(true)} disabled={busy}>{busy && !confirming ? 'Calcul…' : 'Prévisualiser'}</Button>
      {preview && (
        <div className="space-y-3 rounded-2xl bg-muted/50 p-3 text-sm">
          {preview.par_regle.length === 0
            ? <p>Aucune règle active : ajoutez d’abord une entreprise ou un mot-clé, puis relancez l’aperçu.</p>
            : (
              <table className="w-full text-left text-xs">
                <thead className="text-muted-foreground">
                  <tr><th className="py-1 font-medium">Règle</th><th className="py-1 font-medium">À exclure</th><th className="py-1 font-medium">Déjà exclues</th><th className="py-1 font-medium">Avec plan (laissées)</th></tr>
                </thead>
                <tbody>
                  {preview.par_regle.map((r) => (
                    <tr key={r.id} className="border-t">
                      <td className="py-1">{label(r)}</td>
                      <td className="py-1">{count(r.a_exclure, () => setOpen({ rule: r.id, label: label(r), category: 'A_EXCLURE' }), true)}</td>
                      <td className="py-1">{count(r.deja_exclues, () => setOpen({ rule: r.id, label: label(r), category: 'DEJA_EXCLUES' }))}</td>
                      <td className="py-1">{count(r.avec_plan, () => setOpen({ rule: r.id, label: label(r), category: 'AVEC_PLAN' }))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          {preview.par_regle.length > 0 && <p><strong>{total}</strong> commande(s) à passer hors périmètre · {count(preview.a_reintegrer, () => setOpen({ rule: null, label: 'toutes règles', category: 'A_REINTEGRER' }), true)} à réintégrer.</p>}
          {preview.par_regle.length > 0 && <p className="text-xs text-muted-foreground">Cliquez sur un chiffre pour contrôler les commandes concernées, les filtrer, les trier et agir sur une sélection.</p>}
          {changes > 0 && !confirming && <Button variant="danger" onClick={() => setConfirming(true)} disabled={busy}>Appliquer</Button>}
          {confirming && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Confirmer : {total} exclusion(s), {preview.a_reintegrer} réintégration(s) ?</span>
              <Button onClick={() => void run(false)} disabled={busy}>{busy ? 'En cours…' : 'Confirmer'}</Button>
              <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Annuler</Button>
            </div>
          )}
        </div>
      )}
      {open && (
        <ExclusionOrdersDialog rule={open.rule} ruleLabel={open.label} category={open.category}
          onClose={() => setOpen(null)} onChanged={() => void run(true)} />
      )}
    </Card>
  )
}

/** Chiffre cliquable de l'aperçu (texte simple à zéro). */
function count(n: number, onClick: () => void, strong = false) {
  if (!n) return <span className="text-muted-foreground">0</span>
  return (
    <button type="button" onClick={onClick} className={`rounded px-1 underline decoration-dotted underline-offset-2 hover:bg-muted ${strong ? 'font-semibold' : ''}`}>
      {n}
    </button>
  )
}
