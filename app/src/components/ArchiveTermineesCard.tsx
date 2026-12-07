import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { Button, Card, Notice, errMsg } from './ui'

interface Preview { total: number; par_charge: { code: string | null; n: number }[] }

/** Classe en archive les commandes terminées dans le suivi importé et sans plan de prévention. Elles sortent des KPIs. */
export default function ArchiveTermineesCard() {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const reset = () => { setPreview(null); setConfirming(false) }

  const call = (dryRun: boolean) => supabase.rpc('archive_termines_sans_plan', { p_dry_run: dryRun })

  const runPreview = async () => {
    setBusy(true); setErr(null); setMsg(null); setConfirming(false)
    try {
      const { data, error } = await call(true)
      if (error) throw error
      setPreview(data as Preview)
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  const archive = async () => {
    setBusy(true); setErr(null); setMsg(null)
    try {
      const { data, error } = await call(false)
      if (error) throw error
      const res = data as Preview & { archived?: number }
      setMsg(`${res.archived ?? res.total} commande(s) classée(s) en archive, sans plan de prévention.`)
      reset()
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-semibold">Classer les commandes terminées sans plan</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Toutes les lignes de la commande sont « TERMINES » dans le dernier suivi importé, et elle n’a pas de plan de prévention.
          Ces commandes passent en archive avec la mention « classée sans plan de prévention » et sortent des KPIs.
          Elles restent réversibles depuis la liste de l’archivage.
        </p>
      </div>
      {err && <Notice tone="error">{err}</Notice>}
      {msg && <Notice tone="ok">{msg}</Notice>}
      <Button variant="ghost" onClick={() => void runPreview()} disabled={busy}>
        {busy && !confirming ? 'Calcul…' : 'Prévisualiser'}
      </Button>
      {preview && (
        <div className="space-y-3 rounded-2xl bg-muted/50 p-3 text-sm">
          <p><strong>{preview.total}</strong> commande(s) terminée(s) sans plan à classer.</p>
          {preview.par_charge.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {preview.par_charge.map((c) => `${c.code ?? 'sans chargé'} : ${c.n}`).join(' · ')}
            </p>
          )}
          {preview.total > 0 && !confirming && (
            <Button variant="danger" onClick={() => setConfirming(true)} disabled={busy}>Classer ces {preview.total} commande(s)</Button>
          )}
          {confirming && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Confirmer le classement de {preview.total} commande(s) ?</span>
              <Button onClick={() => void archive()} disabled={busy}>{busy ? 'En cours…' : 'Confirmer'}</Button>
              <Button variant="ghost" onClick={reset} disabled={busy}>Annuler</Button>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
