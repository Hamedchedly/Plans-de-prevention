import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { fold, tokens } from '../lib/rules'
import { getReferentiel, type Referentiel } from '../lib/refdata'
import { readCache, writeCache } from '../lib/cache'
import { MultiSelect } from '../components/MultiSelect'
import { buildSuggestion, loadNatureChoices, loadNatureLotPreferences, type LotPrefs, type OrderSuggestion } from '../lib/natureSuggest'
import { addressOf, type OrderRow } from '../lib/types'
import { Badge, Button, Card, EmptyState, IconButton, Notice, PageHeader, fieldClass, errMsg } from '../components/ui'
import { Bubble } from '../components/Bubble'
import { ConfirmDot } from '../components/ConfirmDot'
import CompanyDialog from '../components/CompanyDialog'
import BulkPlanWizard from '../components/BulkPlanWizard'
import OrderActionDialog from '../components/OrderActionDialog'
import { fetchCompanies, type CompanyRow } from './AdminCompanies'
import { Archive, Ban, ArrowRightLeft, CheckCheck, Download, Eye, Inbox, Info, Mail, Pencil, RotateCcw, Send, SlidersHorizontal, Trash2 } from 'lucide-react'
import { RowMenu } from '../components/RowMenu'
import { buildSheetPdf, buildSheetsZip, contactFor, downloadBlob, fetchContacts, fetchSavedLines, natureIdsOf, openPdf, periodLabel, planFileName, readSettings, zipFileNameFor, DEFAULT_ZIP_NAME_TEMPLATE, DEFAULT_GROUP_MAIL_CORPS, DEFAULT_GROUP_MAIL_OBJET, DEFAULT_MAIL_CORPS, DEFAULT_MAIL_OBJET, type Contact, type Line } from '../lib/sheet'
import MailDialog from '../components/MailDialog'
import CompanyMailDialog, { type CompanyMailItem } from '../components/CompanyMailDialog'
import { PipelineBar, type PipelineCounts } from '../components/PipelineBar'
import { YearSelect } from '../components/YearSelect'
import { fetchOrderYears, yearOfIso } from '../lib/years'

/** Suggestions mises en cache : recalculées seulement si la nature ou le texte de la commande change, ou si le référentiel est rechargé. */
const suggestionCache = new Map<string, { ref: Referentiel; learned: Map<string, number>; value: OrderSuggestion }>()
function cachedSuggestion(o: OrderRow, ref: Referentiel, learned: Map<string, number>): OrderSuggestion {
  const key = `${o.order_number}|${o.nature_id ?? ''}|${o.nature_text ?? ''}|${o.description ?? ''}|${o.naac_code ?? ''}`
  const hit = suggestionCache.get(key)
  if (hit && hit.ref === ref && hit.learned === learned) return hit.value
  const value = buildSuggestion(o, ref, learned)
  suggestionCache.set(key, { ref, learned, value })
  return value
}

type Tab = 'NON_QUALIFIEE' | 'A_ENVOYER' | 'EN_ATTENTE_RETOUR' | 'SIGNEE' | 'ARCHIVEE' | 'ENVOYE_MANUELLEMENT' | 'NON_CONCERNEE' | 'DEMANDES' | 'HORS_PERIMETRE' | 'CORBEILLE'
/** Vues hors périmètre : réintégration possible par le responsable. */
const SCOPE_TABS: Tab[] = ['HORS_PERIMETRE']

const MAIN_TABS: { key: Tab; label: string }[] = [
  { key: 'NON_QUALIFIEE', label: 'À qualifier' },
  { key: 'A_ENVOYER', label: 'À envoyer' },
  { key: 'EN_ATTENTE_RETOUR', label: 'En attente retour' },
  { key: 'SIGNEE', label: 'Signées' },
]
const MORE_TABS: { key: Tab; label: string; managerOnly?: boolean }[] = [
  { key: 'ARCHIVEE', label: 'Archivées' },
  { key: 'ENVOYE_MANUELLEMENT', label: 'Envoyées manuellement' },
  { key: 'NON_CONCERNEE', label: 'Non concernées' },
  { key: 'DEMANDES', label: 'Exclusions en attente' },
  { key: 'HORS_PERIMETRE', label: 'Hors périmètre', managerOnly: true },
  { key: 'CORBEILLE', label: 'Corbeille', managerOnly: true },
]
const PLAN_LABEL: Record<string, string> = {
  NON_QUALIFIEE: 'Non qualifiée', A_ENVOYER: 'À envoyer', EN_ATTENTE_RETOUR: 'En attente retour', SIGNEE: 'Signée', ARCHIVEE: 'Archivée',
  ENVOYE_MANUELLEMENT: 'Envoyée manuellement', NON_CONCERNEE: 'Non concernée',
}
// Statut affiché : une fiche enregistrée (A_ENVOYER) est une « Fiche créée », en attente d'envoi.
const STATUS_LABEL: Record<string, string> = { ...PLAN_LABEL, A_ENVOYER: 'Fiche créée' }
/** Onglets dont les commandes peuvent recevoir une fiche (sélection groupée). */
const ACTIONABLE: Tab[] = ['NON_QUALIFIEE', 'A_ENVOYER']
/** Onglets où l'on coche des commandes (actions groupées). */
const SELECTABLE: Tab[] = ['NON_QUALIFIEE', 'A_ENVOYER', 'EN_ATTENTE_RETOUR', 'NON_CONCERNEE']
const PAGE = 15

/** Regroupement des commandes dans la liste (pour sélectionner en lot des cas similaires). */
type Grouping = 'NONE' | 'LOT' | 'KEYWORD' | 'COMPANY'
const GROUPINGS: { key: Grouping; label: string }[] = [
  { key: 'NONE', label: 'Sans regroupement' },
  { key: 'LOT', label: 'Par lot' },
  { key: 'KEYWORD', label: 'Par mots-clés (nature)' },
  { key: 'COMPANY', label: 'Par entreprise' },
]
type SortKey = 'order_number' | 'order_date' | 'company' | 'address' | 'nature' | 'lot' | 'operator' | 'status'
type Sort = { key: SortKey; dir: 1 | -1 }
type Section = { group: string | null; rows: OrderRow[] }
const SORT_KEYS: SortKey[] = ['order_number', 'order_date', 'company', 'address', 'nature', 'lot', 'operator', 'status']
const TAB_KEYS = [...MAIN_TABS, ...MORE_TABS].map((t) => t.key)

/** Vue de la liste, conservée dans l'adresse : /commandes?onglet=SIGNEE&regroupement=LOT&tri=order_date&sens=desc */
export type DashboardView = { onglet?: string; regroupement?: string; tri?: string; sens?: string }

/** Lots enregistrés des fiches (table order_lots), par numéro de commande. */
async function fetchOrderLots(numbers: string[]): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>()
  for (let i = 0; i < numbers.length; i += 300) {
    const { data, error } = await supabase.from('order_lots').select('order_number,lot_code').in('order_number', numbers.slice(i, i + 300))
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as { order_number: string; lot_code: number }[]) {
      out.set(r.order_number, [...(out.get(r.order_number) ?? []), r.lot_code])
    }
  }
  return out
}

/** Périodes par rapport à aujourd'hui : commandes passées depuis N jours. */
const PRESETS: { label: string; days: number | null }[] = [
  { label: '2 semaines', days: 14 },
  { label: '1 mois', days: 31 },
  { label: '3 mois', days: 92 },
  { label: '6 mois', days: 183 },
  { label: '1 an', days: 365 },
  { label: 'Tout', days: null },
]
const DEFAULT_PRESET = 0

const dayOf = (iso: string) => Math.floor(Date.parse(iso) / 86400000)
const todayDay = () => Math.floor(Date.now() / 86400000)
const fmtDay = (n: number) => new Date(n * 86400000).toLocaleDateString('fr-FR')
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR')

/** Taille d'une page de commandes et nombre de pages chargées en parallèle. */
const PAGE_ROWS = 500
const CONCURRENCY = 3

/** Début de la période chargée (null = toutes les commandes). */
const sinceIsoOf = (p: number) => {
  const d = PRESETS[p].days
  return d == null ? null : new Date((todayDay() - d) * 86400000).toISOString()
}

/** Fenêtre de dates chargée : depuis / jusqu'à (exclu). Une année calendaire remplace la période glissante. */
type Win = { since: string | null; until: string | null }
const winOf = (p: number, year: number | null): Win => year == null
  ? { since: sinceIsoOf(p), until: null }
  : { since: `${year}-01-01`, until: `${year + 1}-01-01` }

function ordersQuery(sectors: string[], operators: string[], win: Win) {
  let qb = supabase.from('orders').select('*').is('trashed_at', null)
  if (win.since) qb = qb.gte('order_date', win.since)
  if (win.until) qb = qb.lt('order_date', win.until)
  if (sectors.length) qb = qb.in('sector_code', sectors)
  if (operators.length) qb = qb.in('operator_code', operators)
  return qb
}

async function countOrdersWhere(sectors: string[], operators: string[], win: Win): Promise<number> {
  let qb = supabase.from('orders').select('order_number', { count: 'exact', head: true }).is('trashed_at', null)
  if (win.since) qb = qb.gte('order_date', win.since)
  if (win.until) qb = qb.lt('order_date', win.until)
  if (sectors.length) qb = qb.in('sector_code', sectors)
  if (operators.length) qb = qb.in('operator_code', operators)
  const { count, error } = await qb
  if (error) throw new Error(error.message)
  return count ?? 0
}

/** Commandes plus anciennes que la période chargée (rappel « masquées »). */
async function countOlderOrders(sectors: string[], operators: string[], since: string): Promise<number> {
  let qb = supabase.from('orders').select('order_number', { count: 'exact', head: true }).is('trashed_at', null).lt('order_date', since)
  if (sectors.length) qb = qb.in('sector_code', sectors)
  if (operators.length) qb = qb.in('operator_code', operators)
  const { count, error } = await qb
  if (error) throw new Error(error.message)
  return count ?? 0
}

async function fetchOrderPage(sectors: string[], operators: string[], win: Win, from: number): Promise<OrderRow[]> {
  const { data, error } = await ordersQuery(sectors, operators, win)
    .order('order_date', { ascending: false, nullsFirst: false }).order('order_number')
    .range(from, from + PAGE_ROWS - 1)
  if (error) throw new Error(error.message)
  return (data ?? []) as OrderRow[]
}

/** Charge les pages en parallèle et signale chaque avancée : la liste se remplit au fur et à mesure. */
async function loadOrdersProgressively(
  sectors: string[], operators: string[], win: Win, total: number,
  onProgress: (rows: OrderRow[]) => void, isCurrent: () => boolean,
): Promise<OrderRow[]> {
  const starts: number[] = []
  for (let from = 0; from < total; from += PAGE_ROWS) starts.push(from)
  const out: OrderRow[] = []
  let next = 0
  const worker = async () => {
    while (next < starts.length) {
      const from = starts[next++]
      const page = await fetchOrderPage(sectors, operators, win, from)
      if (!isCurrent()) return
      out.push(...page)
      onProgress([...out])
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, starts.length) }, () => worker()))
  return out
}

const ordersCacheKey = (sectors: string[], operators: string[], presetIdx: number, year: number | null) =>
  `orders:${[...sectors].sort().join(',')}|${[...operators].sort().join(',')}|p${presetIdx}|y${year ?? ''}`

/** Secteurs et chargés proposés dans les filtres, selon ce que l'utilisateur peut voir (sans charger les commandes). */
async function fetchFilterOptions(): Promise<{ sectors: string[]; operators: string[] }> {
  const { data, error } = await supabase.rpc('order_filter_options')
  if (error) throw new Error(error.message)
  const d = (data ?? {}) as { sectors?: string[]; operators?: string[] }
  return { sectors: d.sectors ?? [], operators: d.operators ?? [] }
}

async function fetchTrashedOrders(): Promise<OrderRow[]> {
  const { data, error } = await supabase.from('orders').select('*').not('trashed_at', 'is', null)
    .order('order_date', { ascending: false, nullsFirst: false }).order('order_number')
  if (error) throw new Error(error.message)
  return (data ?? []) as OrderRow[]
}

export default function Dashboard({ onOpen, view, setView }: {
  onOpen: (o: OrderRow) => void
  view: DashboardView
  setView: (patch: DashboardView) => void
}) {
  const { can, profile } = useAuth()
  const isManager = can('RESPONSABLE', 'SUPER_ADMIN')

  const [rows, setRows] = useState<OrderRow[]>([])
  const [trashed, setTrashed] = useState<OrderRow[]>([])
  const [trashedCount, setTrashedCount] = useState(0)
  const [ref, setRef] = useState<Referentiel | null>(null)
  const [companies, setCompanies] = useState<Map<string, CompanyRow>>(new Map())
  const [loading, setLoading] = useState(true)
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [ordersProgress, setOrdersProgress] = useState<{ done: number; total: number } | null>(null)
  const [olderCount, setOlderCount] = useState(0)
  const [filterOptions, setFilterOptions] = useState<{ sectors: string[]; operators: string[] }>({ sectors: [], operators: [] })
  const ordersReq = useRef(0)
  const [err, setErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const [contacts, setContacts] = useState<Map<string, Contact>>(new Map())
  const [dates, setDates] = useState<Map<string, { drafted: string | null; sent: string | null }>>(new Map())
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [mailOrder, setMailOrder] = useState<OrderRow | null>(null)
  const [mailMode, setMailMode] = useState<'envoi' | 'relance'>('envoi')

  const tab: Tab = TAB_KEYS.includes(view.onglet as Tab) ? (view.onglet as Tab) : 'NON_QUALIFIEE'
  const [moreOpen, setMoreOpen] = useState(false)
  const [q, setQ] = useState('')
  /** Filtres multiples. Responsable : aucune commande chargée tant qu'aucun secteur ni chargé n'est coché. */
  const [sectorSel, setSectorSel] = useState<string[]>([])
  const [operatorSel, setOperatorSel] = useState<string[]>([])
  /** Chargé : par défaut seulement ses commandes (case cochée) ; la décocher affiche toutes celles de son secteur. */
  const [mineOnly, setMineOnly] = useState(true)
  const ownOnly = profile?.role === 'CHARGE_OPERATIONS' && mineOnly
  /** Assistant : lecture et envoi seulement, aucune création ni modification de fiche. */
  const readOnlyPlans = profile?.role === 'ASSISTANT'
  /** Super Admin : commandes des utilisateurs hors service masquées, sauf case dédiée. */
  const [outOps, setOutOps] = useState<Set<string>>(new Set())
  /** Mémoire des choix de nature (libellé source → nature), rechargée au chargement de la liste. */
  const [learned, setLearned] = useState<Map<string, number>>(new Map())
  /** Décisions apprises sur les lots des natures (retirés / gardés). */
  const [lotPrefs, setLotPrefs] = useState<LotPrefs>(new Map())
  /** Lots réellement enregistrés pour les fiches créées. */
  const [savedLots, setSavedLots] = useState<Map<string, number[]>>(new Map())
  const [showOutOfService, setShowOutOfService] = useState(false)
  const hiddenByService = (o: OrderRow) => profile?.role === 'SUPER_ADMIN' && !showOutOfService && outOps.has(o.operator_code ?? '')
  const [lotFilter, setLotFilter] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  const [preset, setPreset] = useState(DEFAULT_PRESET)
  /** Année calendaire choisie (null = période glissante). */
  const [year, setYear] = useState<number | null>(null)
  const [years, setYears] = useState<number[]>([])
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const grouping: Grouping = view.regroupement === 'LOT' ? 'LOT' : view.regroupement === 'KEYWORD' ? 'KEYWORD' : view.regroupement === 'COMPANY' ? 'COMPANY' : 'NONE'
  const sortKey: SortKey = SORT_KEYS.includes(view.tri as SortKey) ? (view.tri as SortKey) : 'order_date'
  const sort: Sort = {
    key: sortKey,
    dir: view.sens === 'asc' ? 1 : view.sens === 'desc' ? -1 : sortKey === 'order_date' ? -1 : 1,
  }

  const [wizard, setWizard] = useState<{ orders: OrderRow[]; initial?: Map<string, Line>; mode: 'create' | 'edit' } | null>(null)
  const [actionOrder, setActionOrder] = useState<OrderRow | null>(null)
  const [companyFor, setCompanyFor] = useState<string | null>(null)
  const [fileTemplate, setFileTemplate] = useState('{entreprise}_{commande}_{secteur}_Plan de prévention')
  const [zipTemplate, setZipTemplate] = useState(DEFAULT_ZIP_NAME_TEMPLATE)

  useEffect(() => { fetchOrderYears().then(setYears).catch(() => setYears([])) }, [])

  useEffect(() => {
    if (profile?.role !== 'SUPER_ADMIN') return
    void supabase.from('profiles').select('operator_code').eq('in_service', false).then(({ data }) => {
      setOutOps(new Set(((data ?? []) as { operator_code: string | null }[]).map((p) => p.operator_code ?? '').filter(Boolean)))
    })
  }, [profile?.role])

  useEffect(() => {
    void supabase.rpc('app_setting_get', { p_key: 'file_name_template' }).then(({ data }) => {
      if (typeof data === 'string' && data.trim()) setFileTemplate(data)
    })
    void supabase.rpc('app_setting_get', { p_key: 'zip_name_template' }).then(({ data }) => {
      if (typeof data === 'string' && data.trim()) setZipTemplate(data)
    })
  }, [])

  /** Recharge les commandes des secteurs, chargés et de la période choisis. Responsable sans filtre : rien n'est chargé. */
  const refreshOrders = async (sectors: string[], operators: string[], presetIdx: number, yearSel: number | null) => {
    const req = ++ordersReq.current
    const isCurrent = () => req === ordersReq.current
    if (isManager && sectors.length === 0 && operators.length === 0) {
      setRows([]); setContacts(new Map()); setDates(new Map()); setOrdersLoading(false); setOrdersProgress(null); setOlderCount(0)
      return
    }
    const win = winOf(presetIdx, yearSel)
    const key = ordersCacheKey(sectors, operators, presetIdx, yearSel)
    // Affichage immédiat avec la dernière version gardée dans le navigateur, puis mise à jour depuis le serveur
    const cached = readCache<OrderRow[]>(key)
    setRows(cached?.value ?? [])
    setOrdersLoading(true); setOrdersProgress(null)
    try {
      const [total, older] = await Promise.all([
        countOrdersWhere(sectors, operators, win),
        win.since && !win.until ? countOlderOrders(sectors, operators, win.since) : Promise.resolve(0),
      ])
      if (!isCurrent()) return
      setOlderCount(older)
      setOrdersProgress({ done: 0, total })
      const orders = await loadOrdersProgressively(sectors, operators, win, total, (partial) => {
        if (!isCurrent()) return
        setRows(partial)
        setOrdersProgress({ done: partial.length, total })
      }, isCurrent)
      if (!isCurrent()) return
      setRows(orders)
      writeCache(key, orders)
      setVersion((v) => v + 1)
      // Personne à alerter et dates de fiche : complètent la liste sans la retarder
      const planned = orders.filter((o) => o.plan_status !== 'NON_QUALIFIEE').map((o) => o.order_number)
      const [contactsMap, datesRes, lotsMap] = await Promise.all([
        fetchContacts(orders.map((o) => o.operator_code ?? '')).catch(() => new Map<string, Contact>()),
        planned.length ? supabase.rpc('plan_dates', { p_orders: planned }) : Promise.resolve({ data: [] as unknown[], error: null }),
        planned.length ? fetchOrderLots(planned).catch(() => new Map<string, number[]>()) : Promise.resolve(new Map<string, number[]>()),
      ])
      if (!isCurrent()) return
      setContacts(contactsMap)
      setSavedLots(lotsMap)
      const dts = new Map<string, { drafted: string | null; sent: string | null }>()
      for (const r of (datesRes.data ?? []) as { order_number: string; drafted_at: string | null; sent_at: string | null }[]) {
        dts.set(r.order_number, { drafted: r.drafted_at, sent: r.sent_at })
      }
      setDates(dts)
    } catch (e) {
      if (isCurrent()) setErr(errMsg(e))
    } finally {
      if (isCurrent()) { setOrdersLoading(false); setOrdersProgress(null) }
    }
  }

  /** Changement de période : nouvelle fenêtre chargée depuis le serveur. */
  const changePreset = (p: number) => { setYear(null); setPreset(p); void refreshOrders(sectorSel, operatorSel, p, null) }
  const changeYear = (y: number | null) => { setYear(y); void refreshOrders(sectorSel, operatorSel, preset, y) }
  // Dernière sélection de filtres et de période : relue à la fin du chargement initial, pour ne pas écraser un changement fait entre-temps.
  const selRef = useRef({ sectors: sectorSel, operators: operatorSel, preset, year })
  useEffect(() => { selRef.current = { sectors: sectorSel, operators: operatorSel, preset, year } }, [sectorSel, operatorSel, preset, year])

  // Archivage automatique : au plus une fois toutes les 10 minutes et par session (il ne fait rien de nouveau entre-temps).
  const ARCHIVE_EVERY_MS = 10 * 60 * 1000
  const archiveDue = () => {
    try {
      const last = Number(sessionStorage.getItem('pp-archive-at') ?? 0)
      if (Date.now() - last < ARCHIVE_EVERY_MS) return false
      sessionStorage.setItem('pp-archive-at', String(Date.now()))
      return true
    } catch {
      return true
    }
  }

  const load = async () => {
    setLoading(true); setErr(null)
    try {
      const archiving = archiveDue()
        ? supabase.rpc('auto_archive_plans').then(({ data }) => (typeof data === 'number' ? data : 0), () => 0)
        : Promise.resolve(0)
      const [, referentiel, comps, trashedRes, settingsRes, options] = await Promise.all([
        archiving, getReferentiel(), fetchCompanies().catch(() => []),
        supabase.from('orders').select('order_number', { count: 'exact', head: true }).not('trashed_at', 'is', null),
        readSettings(), fetchFilterOptions(),
      ])
      setRef(referentiel)
      setCompanies(new Map(comps.map((c) => [c.isis_code, c])))
      setTrashedCount(trashedRes.count ?? 0)
      setSettings(settingsRes)
      setFilterOptions(options)
      setLearned(await loadNatureChoices())
      setLotPrefs(await loadNatureLotPreferences())
      setLoading(false)
      const cur = selRef.current
      await refreshOrders(cur.sectors, cur.operators, cur.preset, cur.year)
    } catch (e) { setErr(errMsg(e)); setLoading(false) }
  }
  // Au montage, aucun filtre n'est coché : load() ne charge alors aucune commande pour le responsable.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [])

  // La corbeille n'est chargée que lorsqu'on l'ouvre.
  useEffect(() => {
    if (tab !== 'CORBEILLE' || !isManager) return
    fetchTrashedOrders().then(setTrashed).catch((e) => setErr(errMsg(e)))
  }, [tab, version, isManager])

  // Une seule logique de proposition de nature, partagée avec la création de fiche et l'éditeur.
  const suggestions = useMemo(() => {
    const out = new Map<string, OrderSuggestion>()
    if (!ref) return out
    for (const o of rows) out.set(o.order_number, cachedSuggestion(o, ref, learned))
    return out
  }, [rows, ref, learned])

  const sectors = filterOptions.sectors
  const operators = filterOptions.operators.filter((c) => showOutOfService || !outOps.has(c))
  const lotOptions = useMemo(() => ref?.lots ?? [], [ref])
  const groupOptions = useMemo(
    () => [...new Set([...suggestions.values()].filter((s) => s.confident).map((s) => s.group).filter(Boolean))] as string[],
    [suggestions])

  // Groupes repliés par défaut ; « Tout déplier » / « Tout plier » dans la barre de regroupement
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  useEffect(() => { setOpenGroups(new Set()) }, [grouping])

  // Barre d'avancement : le chargé voit ses propres commandes ; le responsable voit la vue choisie (chargé + secteur)
  const pipelineOps = profile?.role === 'CHARGE_OPERATIONS' ? (profile.operator_code ? [profile.operator_code] : []) : operatorSel
  const pipeline: PipelineCounts = { attente: 0, fait: 0, envoye: 0, retour: 0 }
  for (const o of rows) {
    if (o.scope_status !== 'IN_SCOPE') continue
    if (hiddenByService(o)) continue
    if (sectorSel.length && !sectorSel.includes(o.sector_code ?? '')) continue
    if (pipelineOps.length && !pipelineOps.includes(o.operator_code ?? '')) continue
    if (year != null && yearOfIso(o.order_date) !== year) continue
    if (o.plan_status === 'NON_QUALIFIEE') pipeline.attente++
    else if (o.plan_status === 'A_ENVOYER') pipeline.fait++
    else if (o.plan_status === 'EN_ATTENTE_RETOUR') pipeline.envoye++
    else if (o.plan_status === 'SIGNEE') pipeline.retour++
  }

  const cutoffOf = (p: number) => PRESETS[p].days == null ? null : todayDay() - (PRESETS[p].days as number)

  const inTab = (o: OrderRow, t: Tab) => {
    if (t === 'HORS_PERIMETRE') return o.scope_status === 'OUT_OF_SCOPE'
    return o.scope_status === 'IN_SCOPE' && o.plan_status === t
  }
  const isScopeTab = SCOPE_TABS.includes(tab)
  // Fiches créées ou envoyées dont la personne à alerter n'est pas complète
  const sansContact = rows.filter((o) => o.scope_status === 'IN_SCOPE'
    && (o.plan_status === 'A_ENVOYER' || o.plan_status === 'EN_ATTENTE_RETOUR')
    && !contacts.get(o.operator_code ?? '')?.complete)
  const sansContactCodes = [...new Set(sansContact.map((o) => o.operator_code ?? '—'))]

  const terms = tokens(q)
  // Lot affiché (même règle que la colonne « Lot »)
  /** Lots à afficher : ceux de la fiche si elle est créée, sinon ceux identifiés dans l'export. */
  const lotInfoOf = (o: OrderRow): { codes: number[]; toConfirm: boolean; reason: string } => {
    const sg = suggestions.get(o.order_number)
    const saved = o.plan_status !== 'NON_QUALIFIEE' ? savedLots.get(o.order_number) : undefined
    if (saved?.length) return { codes: saved, toConfirm: false, reason: '' }
    return { codes: sg?.lots ?? [], toConfirm: (sg?.lotStatus ?? 'UNKNOWN') !== 'OK', reason: sg?.lotReason ?? 'Lot à choisir.' }
  }
  const matches = (o: OrderRow) => {
    if (!terms.length) return true
    const hay = fold([o.order_number, addressOf(o), o.city, o.tranche_name, o.nature_text, o.description, o.isis_code].filter(Boolean).join(' '))
    return terms.every((t) => hay.includes(t))
  }
  const matchesFilters = (o: OrderRow, cut: number | null) => {
    const sg = suggestions.get(o.order_number)
    const codes = lotInfoOf(o).codes
    if (lotFilter && !(lotFilter === 'NONE' ? codes.length === 0 : codes.includes(Number(lotFilter)))) return false
    if (groupFilter && (!sg?.confident || sg.group !== groupFilter)) return false
    if (cut != null && (!o.order_date || dayOf(o.order_date) < cut)) return false
    return true
  }

  const passesFilters = (o: OrderRow, cut: number | null) =>
    !hiddenByService(o) && (year == null || yearOfIso(o.order_date) === year) && (!ownOnly || o.operator_code === profile?.operator_code) && (!sectorSel.length || sectorSel.includes(o.sector_code ?? '')) && (!operatorSel.length || operatorSel.includes(o.operator_code ?? '')) && matches(o) && matchesFilters(o, cut)

  // Période : le serveur ne charge que la période choisie (défaut : 2 semaines)
  const activePreset = preset
  const cutoff = year == null ? cutoffOf(activePreset) : null
  const hiddenOld = olderCount

  const base = rows.filter((o) => passesFilters(o, cutoff))
  const visible = base.filter((o) => inTab(o, tab))
  const isTrashView = tab === 'CORBEILLE'
  const list = isTrashView ? trashed.filter(matches) : visible
  const canSelectOrder = (o: OrderRow) => (SELECTABLE.includes(tab) && o.scope_status === 'IN_SCOPE') || (isScopeTab && isManager)
  const colCount = (SELECTABLE.includes(tab) || isScopeTab ? 1 : 0) + (isManager ? 8 : 7)
  const lotNameOf = (codes: number[]) => codes.map((c) => ref?.lotNameByCode.get(c) ?? `Lot ${c}`).join(' · ')
  const lotLabelOf = (o: OrderRow): string | null => {
    const codes = lotInfoOf(o).codes
    return codes.length ? lotNameOf(codes) : null
  }
  const groupOf = (o: OrderRow): string => {
    if (grouping === 'LOT') return lotLabelOf(o) ?? 'Sans lot identifié'
    if (grouping === 'COMPANY') return companies.get(o.isis_code ?? '')?.name || o.isis_code || 'Sans entreprise'
    const sg = suggestions.get(o.order_number)
    return sg?.confident && sg.group ? sg.group : 'Sans mot-clé identifié'
  }
  const sortText = (o: OrderRow, k: SortKey): string => {
    switch (k) {
      case 'order_number': return o.order_number
      case 'order_date': return o.order_date ?? ''
      case 'company': return o.isis_code ? companies.get(o.isis_code)?.name || o.isis_code : ''
      case 'address': return [addressOf(o), o.city].filter(Boolean).join(', ')
      case 'nature': return o.nature_text ?? ''
      case 'lot': return lotLabelOf(o) ?? ''
      case 'operator': return o.operator_code ?? ''
      case 'status': return o.plan_status
    }
  }
  const compareOrders = (a: OrderRow, b: OrderRow) => {
    const va = sortText(a, sort.key), vb = sortText(b, sort.key)
    if ((!va || !vb) && va !== vb) return va ? -1 : 1 // valeurs vides toujours en fin de liste
    return va.localeCompare(vb, 'fr', { numeric: true, sensitivity: 'base' }) * sort.dir
      || a.order_number.localeCompare(b.order_number, 'fr', { numeric: true })
  }
  const ordered = [...list].sort((a, b) => {
    if (grouping !== 'NONE') {
      const ga = groupOf(a), gb = groupOf(b)
      if (ga !== gb) return Number(ga.startsWith('Sans')) - Number(gb.startsWith('Sans')) || ga.localeCompare(gb, 'fr')
    }
    return compareOrders(a, b)
  })
  // Pagination appliquée après tri et regroupement
  const shownRows = ordered.slice(0, limit)
  const sections: Section[] = []
  for (const o of shownRows) {
    const g = grouping === 'NONE' ? null : groupOf(o)
    const last = sections[sections.length - 1]
    if (last && last.group === g) last.rows.push(o)
    else sections.push({ group: g, rows: [o] })
  }
  const groupKeys = grouping === 'NONE' ? [] : [...new Set(list.map(groupOf))]
  const allGroupsOpen = groupKeys.length > 0 && groupKeys.every((g) => openGroups.has(g))
  const toggleAllGroups = () => setOpenGroups(allGroupsOpen ? new Set() : new Set(groupKeys))
  const toggleGroupOpen = (g: string) => setOpenGroups((s) => {
    const next = new Set(s)
    if (next.has(g)) next.delete(g); else next.add(g)
    return next
  })

  // Ligne d'en-tête de groupe : sélection de tous les cas du groupe
  const groupRow = (g: string) => {
    const members = list.filter((o) => canSelectOrder(o) && groupOf(o) === g).map((o) => o.order_number)
    const total = list.filter((o) => groupOf(o) === g).length
    const all = members.length > 0 && members.every((n) => selected.has(n))
    const nSel = members.filter((n) => selected.has(n)).length
    return (
      <tr key={`g-${g}`} className="bg-muted/40">
        <td colSpan={colCount} className="px-3 py-2">
          <div className="flex flex-wrap items-center gap-3 text-sm font-medium">
            {members.length > 0 && (
              <input type="checkbox" aria-label={`Sélectionner le groupe ${g}`} checked={all}
                onChange={() => setSelected((s) => {
                  const next = new Set(s)
                  members.forEach((n) => (all ? next.delete(n) : next.add(n)))
                  return next
                })} />
            )}
            <button type="button" onClick={() => toggleGroupOpen(g)} aria-expanded={openGroups.has(g)}
              className="flex items-center gap-2 text-left hover:text-foreground">
              <span className={`inline-block transition-transform ${openGroups.has(g) ? 'rotate-90' : ''}`} aria-hidden="true">▸</span>
              <span>{g}</span>
            </button>
            <span className="text-xs font-normal text-muted-foreground">
              {total} commande(s){members.length > 0 && ` · ${nSel} sélectionnée(s) sur ${members.length}`}
            </span>
          </div>
        </td>
      </tr>
    )
  }
  const toggleSort = (k: SortKey) => {
    const dir = sort.key === k ? -sort.dir : k === 'order_date' ? -1 : 1
    setView({ tri: k, sens: dir === 1 ? 'asc' : 'desc' })
  }
  const sortTh = (k: SortKey, label: string) => (
    <th className="px-3 py-2 font-medium" aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => toggleSort(k)}
        className={`inline-flex items-center gap-1 uppercase hover:text-foreground ${sort.key === k ? 'text-foreground' : ''}`}>
        {label}<span aria-hidden="true">{sort.key === k ? (sort.dir === 1 ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  )
  const count = (t: Tab) => (t === 'CORBEILLE' ? trashedCount : base.filter((o) => inTab(o, t)).length)
  const actionableVisible = visible.filter((o) => (SELECTABLE.includes(tab) && o.scope_status === 'IN_SCOPE') || (isScopeTab && isManager))
  const activeMore = MORE_TABS.find((t) => t.key === tab)

  // Retour à 15 lignes dès qu'on change d'onglet ou de filtre.
  useEffect(() => { setLimit(PAGE) }, [tab, q, sectorSel, operatorSel, lotFilter, groupFilter, preset, year, grouping, sort.key, sort.dir])

  const changeTab = (t: Tab) => { setView({ onglet: t }); setSelected(new Set()); setMoreOpen(false) }
  const toggle = (n: string) => setSelected((s) => { const next = new Set(s); next.has(n) ? next.delete(n) : next.add(n); return next })
  const allChecked = actionableVisible.length > 0 && actionableVisible.every((o) => selected.has(o.order_number))
  const toggleAll = () => setSelected(allChecked ? new Set() : new Set(actionableVisible.map((o) => o.order_number)))

  const runAction = async (rpc: string, params: Record<string, unknown>, done: string) => {
    setBusy(true); setErr(null)
    const { error } = await supabase.rpc(rpc, params)
    setBusy(false)
    if (error) { setErr(error.message); return }
    setSelected(new Set())
    setNotice(done)
    await load()
  }

  const returnReceived = (o: OrderRow) => {
    if (!window.confirm(`Marquer le retour de l’entreprise pour la commande ${o.order_number} ?\nLa fiche passera en « Signée ».`)) return
    void runAction('advance_plan_status', { p_order: o.order_number, p_to: 'SIGNEE' }, `Retour enregistré : commande ${o.order_number} signée.`)
  }
  /** Retour reçu pour plusieurs fiches : passage en « Signée », une par une, arrêt à la première erreur. */
  const markReceivedMany = (numbers: string[]) => {
    if (!window.confirm(`Marquer le retour de ${numbers.length} entreprise(s) ?\nLes fiches passeront en « Signée ».`)) return
    void (async () => {
      setBusy(true); setErr(null)
      let done = 0
      for (const n of numbers) {
        const { error } = await supabase.rpc('advance_plan_status', { p_order: n, p_to: 'SIGNEE' })
        if (error) { setErr(`${n} : ${error.message}`); break }
        done++
      }
      setBusy(false)
      setSelected(new Set())
      setNotice(`${done} retour(s) enregistré(s) : fiche(s) signée(s).`)
      await load()
    })()
  }
  const archiveOrder = (o: OrderRow) => {
    if (!window.confirm(`Archiver la commande ${o.order_number} ?`)) return
    void runAction('advance_plan_status', { p_order: o.order_number, p_to: 'ARCHIVEE' }, `Commande ${o.order_number} archivée.`)
  }
  /** Couleur de ligne : rouge = plus d'un mois sans action, gris = obsolète, orange = envoyée sans retour, vert = signée archivée. */
  // Couleur de ligne = statut d'avancement. Légende : seulement celle de la vue en cours.
  const isOverdue = (o: OrderRow) => o.plan_status === 'NON_QUALIFIEE' && !!o.order_date && dayOf(o.order_date) < todayDay() - 31
  const rowTone = (o: OrderRow) => {
    if (o.scope_status !== 'IN_SCOPE') return ''
    if (isOverdue(o)) return 'bg-red-100'
    if (o.plan_status === 'ARCHIVEE') {
      if (o.archive_reason === 'OBSOLETE') return 'bg-stone-200 text-stone-600'
      if (o.archive_reason === 'ENVOI_SANS_RETOUR') return 'bg-orange-50'
      if (o.archive_reason === 'SIGNEE_6_MOIS') return 'bg-green-50'
      return ''
    }
    if (o.plan_status === 'A_ENVOYER') return 'bg-yellow-50'
    if (o.plan_status === 'EN_ATTENTE_RETOUR') return 'bg-zinc-100'
    if (o.plan_status === 'SIGNEE') return 'bg-green-50'
    return ''
  }
  const legendItems: { swatch: string; label: string }[] = tab === 'NON_QUALIFIEE'
    ? [{ swatch: 'bg-red-100', label: 'Fond rouge : plus d’un mois sans action' }]
    : tab === 'A_ENVOYER' ? [{ swatch: 'bg-yellow-300', label: 'À envoyer' }]
    : tab === 'EN_ATTENTE_RETOUR' ? [{ swatch: 'bg-zinc-300', label: 'En attente de retour' }]
    : tab === 'SIGNEE' ? [{ swatch: 'bg-green-300', label: 'Signée' }]
    : tab === 'ARCHIVEE' ? [
      { swatch: 'bg-stone-300', label: 'Obsolète (6 mois sans action)' },
      { swatch: 'bg-orange-300', label: 'Envoyée sans retour (archivée 6 mois)' },
      { swatch: 'bg-green-300', label: 'Signée (archivée 6 mois)' },
    ]
    : []

  const sendManually = (ids: string[]) => {
    if (!ids.length) return
    if (!window.confirm(`Marquer ${ids.length} commande(s) comme envoyée(s) manuellement ?\nElles ne figureront plus dans vos listes à traiter.`)) return
    void runAction('mark_sent_manually', { p_orders: ids }, `${ids.length} commande(s) marquée(s) comme envoyée(s) manuellement.`)
  }
  const restoreManual = (ids: string[]) => {
    if (!ids.length) return
    void runAction('unmark_sent_manually', { p_orders: ids }, `${ids.length} commande(s) remise(s) à traiter.`)
  }
  /** Remise à qualifier : une commande non concernée revient dans « À qualifier » (un appel par commande). */
  const restoreNotConcerned = async (ids: string[]) => {
    if (!ids.length) return
    setBusy(true); setErr(null)
    for (const n of ids) {
      const { error } = await supabase.rpc('unmark_not_concerned', { p_order: n })
      if (error) { setBusy(false); setErr(`${n} : ${error.message}`); await load(); return }
    }
    setBusy(false)
    setSelected(new Set())
    setNotice(`${ids.length} commande(s) remise(s) à qualifier.`)
    await load()
  }
  const reintegrate = (o: OrderRow) =>
    void runAction('set_order_scope', { p_order: o.order_number, p_scope: 'IN_SCOPE', p_override: true, p_comment: null }, `Commande ${o.order_number} réintégrée au périmètre.`)
  const reintegrateMany = async (numbers: string[]) => {
    if (!numbers.length) return
    if (!window.confirm(`Réintégrer ${numbers.length} commande(s) au périmètre ?\nElles seront à qualifier.`)) return
    setBusy(true); setErr(null)
    for (const n of numbers) {
      const { error } = await supabase.rpc('set_order_scope', { p_order: n, p_scope: 'IN_SCOPE', p_override: true, p_comment: null })
      if (error) { setErr(`${n} : ${error.message}`); break }
    }
    setBusy(false)
    setSelected(new Set())
    setNotice(`${numbers.length} commande(s) réintégrée(s) au périmètre.`)
    await load()
  }
  const setTrashedState = (numbers: string[], toTrash: boolean) => {
    if (toTrash && !window.confirm(`Mettre ${numbers.length} commande(s) à la corbeille ? Elles sortent des listes ; elles peuvent être restaurées à tout moment.`)) return
    void runAction('set_orders_trashed', { p_orders: numbers, p_trashed: toTrash },
      toTrash ? `${numbers.length} commande(s) mise(s) à la corbeille.` : `${numbers.length} commande(s) restaurée(s).`)
  }

  const manualTab = tab === 'ENVOYE_MANUELLEMENT'
  const selectedOrders = rows.filter((o) => selected.has(o.order_number))
  const companyNameOf = (isis: string | null) => (isis ? companies.get(isis)?.name || isis : '')

  // Fiches enregistrées : prévisualiser, modifier, télécharger (données relues depuis la base)
  const savedLine = async (o: OrderRow): Promise<Line> => {
    if (!ref) throw new Error('Référentiel non chargé')
    const map = await fetchSavedLines([o])
    const l = map.get(o.order_number)
    if (!l) throw new Error('Fiche introuvable')
    return l
  }
  const previewSheet = async (o: OrderRow) => {
    if (!ref) return
    try {
      const l = await savedLine(o)
      openPdf(await buildSheetPdf(l, o, ref, companyNameOf(o.isis_code), contactFor(contacts, o)))
    } catch (e) { setErr(errMsg(e)) }
  }
  const downloadSheet = async (o: OrderRow) => {
    if (!ref) return
    try {
      const l = await savedLine(o)
      const bytes = await buildSheetPdf(l, o, ref, companyNameOf(o.isis_code), contactFor(contacts, o))
      const name = planFileName(fileTemplate, { entreprise: companyNameOf(o.isis_code) || o.order_number, commande: o.order_number, secteur: o.sector_code ?? '' })
      downloadBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), name)
    } catch (e) { setErr(errMsg(e)) }
  }
  const editSheet = async (o: OrderRow) => {
    if (!ref) return
    try {
      const initial = await fetchSavedLines([o])
      setWizard({ orders: [o], initial, mode: 'edit' })
    } catch (e) { setErr(errMsg(e)) }
  }
  /** Envoi groupé : un seul mail à l'entreprise listant ses commandes et leurs natures (ZIP joint à la main). */
  const [companyMail, setCompanyMail] = useState<{ orders: OrderRow[]; items: CompanyMailItem[] } | null>(null)
  const sameCompany = selectedOrders.length > 1 && new Set(selectedOrders.map((o) => o.isis_code ?? '')).size === 1
  const openCompanyMail = async () => {
    if (!ref || !sameCompany) return
    setBusy(true); setErr(null)
    try {
      const map = await fetchSavedLines(selectedOrders)
      const items = selectedOrders.map((o) => {
        const l = map.get(o.order_number)
        const labels = l ? natureIdsOf(l).map((id) => ref.natures.find((n) => n.id === id)?.label).filter((x): x is string => !!x) : []
        return { order: o.order_number, nature: labels.join(' ; ') || o.nature_text || '', period: l ? periodLabel(l) : '' }
      })
      setCompanyMail({ orders: selectedOrders, items })
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  const downloadSelectedZip = async () => {
    if (!ref || !selectedOrders.length) return
    setBusy(true); setErr(null)
    try {
      const map = await fetchSavedLines(selectedOrders)
      const lines = selectedOrders.map((o) => map.get(o.order_number)).filter((l): l is Line => !!l)
      const byNumber = new Map(selectedOrders.map((o) => [o.order_number, o]))
      const { blob, count, failures } = await buildSheetsZip(lines, byNumber, ref, companyNameOf, (x) => contactFor(contacts, x), fileTemplate, setNotice)
      if (count > 0) downloadBlob(blob, zipFileNameFor(zipTemplate, selectedOrders, count, companyNameOf))
      if (failures.length) setErr(`${failures.length} PDF non généré(s) :\n${failures.join('\n')}`)
      else setNotice(`${count} PDF téléchargé(s).`)
    } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Commandes"
        subtitle={<>
          <span>Connecté comme {profile?.email}</span>
        </>}
        actions={<Button variant="ghost" onClick={() => void load()} disabled={loading}>Actualiser</Button>}
      />

      {ordersLoading && ordersProgress && (() => {
        const pct = ordersProgress.total ? Math.min(100, Math.round((ordersProgress.done / ordersProgress.total) * 100)) : 100
        return (
          <div role="status" aria-live="polite" className="fixed bottom-4 left-1/2 z-50 w-[min(92vw,22rem)] -translate-x-1/2 rounded-lg border border-border bg-card p-3 shadow-lg">
            <div className="flex items-center justify-between text-xs">
              <span>Chargement des commandes</span>
              <span className="font-semibold">{pct} %</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded bg-muted">
              <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">{ordersProgress.done} sur {ordersProgress.total} commandes</p>
          </div>
        )
      })()}

      <Card className="space-y-4">
        <div>
          <h2 className="text-base font-semibold">{profile?.role === 'CHARGE_OPERATIONS' ? 'Mes plans' : 'Avancement des plans'}</h2>
          <p className="text-xs text-muted-foreground">Commandes dans le périmètre. Cliquez sur une partie de la barre pour ouvrir la liste correspondante.</p>
        </div>
        <PipelineBar counts={pipeline} onSelect={(t) => changeTab(t as Tab)} />
      </Card>

      <Card className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2 md:items-end">
          <div>
            <label className="mb-1 block text-xs text-muted-foreground">Recherche</label>
            <input className={`${fieldClass} w-full`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="N° commande, adresse, nature…" />
          </div>
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {year != null ? <>Commandes de l’année <span className="font-semibold text-foreground">{year}</span></> : <>Commandes passées depuis <span className="font-semibold text-foreground">{PRESETS[activePreset].label}</span></>}
                {cutoff != null && <> · depuis le {fmtDay(cutoff)}</>}
              </p>
              {!isTrashView && cutoff != null && hiddenOld > 0 && (
                <Bubble tone="warn" label={`${hiddenOld} masquée${hiddenOld > 1 ? 's' : ''}`}>
                  <p>{hiddenOld} commande{hiddenOld > 1 ? 's' : ''} plus ancienne{hiddenOld > 1 ? 's' : ''} que le filtre « {PRESETS[activePreset].label} » {hiddenOld > 1 ? 'sont masquées' : 'est masquée'}.</p>
                  <Button variant="ghost" size="sm" className="mt-3" onClick={() => changePreset(PRESETS.length - 1)}>Tout afficher</Button>
                </Bubble>
              )}
            </div>
            <YearSelect years={years} value={year} onChange={changeYear} />
            <input type="range" aria-label="Période des commandes" className="w-full accent-primary" min={0} max={PRESETS.length - 1} step={1}
              value={activePreset} onChange={(e) => changePreset(Number(e.target.value))} />
            <div className="flex justify-between text-xs text-muted-foreground">
              {PRESETS.map((p, i) => (
                <button key={p.label} type="button" onClick={() => changePreset(i)}
                  className={i === activePreset ? 'font-semibold text-foreground' : 'hover:text-foreground'}>{p.label}</button>
              ))}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-4">
        <MultiSelect label="Secteur" options={sectors} value={sectorSel} placeholder={isManager ? 'Choisir…' : 'Tous mes secteurs'}
          onChange={(v) => { setSectorSel(v); void refreshOrders(v, operatorSel, preset, year) }} />
        {isManager && (
          <MultiSelect label="Chargé" options={operators} value={operatorSel} placeholder="Choisir…"
            onChange={(v) => { setOperatorSel(v); void refreshOrders(sectorSel, v, preset, year) }} />
        )}
        {profile?.role === 'CHARGE_OPERATIONS' && (
          <label className="flex items-center gap-2 self-center text-sm">
            <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />
            Mes commandes uniquement
          </label>
        )}
        {profile?.role === 'SUPER_ADMIN' && outOps.size > 0 && (
          <label className="flex items-center gap-2 self-center text-sm">
            <input type="checkbox" checked={showOutOfService} onChange={(e) => setShowOutOfService(e.target.checked)} />
            Afficher les commandes des hors service
          </label>
        )}
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Lot (suggéré)</label>
          <select className={`${fieldClass} w-full`} value={lotFilter} onChange={(e) => setLotFilter(e.target.value)}>
            <option value="">Tous</option>
            <option value="NONE">Sans lot identifié</option>
            {lotOptions.map((l) => <option key={l.code} value={String(l.code)}>{l.name}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">Nature (approx.)</label>
          <select className={`${fieldClass} w-full`} value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
            <option value="">Toutes</option>
            {groupOptions.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
        </div>
      </Card>

      <div className="flex flex-wrap items-center gap-1 border-b border-border">
        {MAIN_TABS.map((t) => (
          <button key={t.key} onClick={() => changeTab(t.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.key ? 'border-primary font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            {t.label} <span className="text-xs">({count(t.key)})</span>
          </button>
        ))}
        <div className="relative">
          <button onClick={() => setMoreOpen((v) => !v)} aria-haspopup="menu" aria-expanded={moreOpen} aria-label="Autres vues"
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${activeMore ? 'border-primary font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            {activeMore ? <>{activeMore.label} <span className="text-xs">({count(activeMore.key)})</span></> : '⋯'}
          </button>
          {moreOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMoreOpen(false)} />
              <div role="menu" className="absolute left-0 z-20 mt-1 w-64 overflow-hidden rounded-md border border-border bg-card shadow-lg">
                {MORE_TABS.filter((t) => !t.managerOnly || isManager).map((t) => (
                  <button key={t.key} role="menuitem" onClick={() => changeTab(t.key)}
                    className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-muted ${tab === t.key ? 'font-semibold' : ''}`}>
                    <span>{t.label}</span><span className="text-xs text-muted-foreground">{count(t.key)}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {selected.size > 0 && (SELECTABLE.includes(tab) || manualTab || isScopeTab) && (
        <div className="inline-flex max-w-full flex-wrap items-center gap-2 self-start rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <span className="mr-auto font-medium">{selected.size} sélectionnée(s)</span>
          {!readOnlyPlans && tab === 'NON_QUALIFIEE' && <Button onClick={() => setWizard({ orders: selectedOrders, mode: 'create' })} disabled={busy || !ref}>Créer les fiches</Button>}
          {(tab === 'A_ENVOYER' || tab === 'EN_ATTENTE_RETOUR') && <Button onClick={() => void downloadSelectedZip()} disabled={busy || !ref}>Télécharger les PDF (ZIP)</Button>}
          {!readOnlyPlans && tab === 'A_ENVOYER' && sameCompany && <Button onClick={() => void openCompanyMail()} disabled={busy || !ref}>Envoyer à l’entreprise</Button>}
          {!readOnlyPlans && tab === 'EN_ATTENTE_RETOUR' && <Button onClick={() => markReceivedMany([...selected])} disabled={busy}>Marquer comme reçu</Button>}
          {!readOnlyPlans && ACTIONABLE.includes(tab) && <Button variant="ghost" onClick={() => sendManually([...selected])} disabled={busy}>Déjà envoyée manuellement</Button>}
          {!readOnlyPlans && manualTab && <Button variant="ghost" onClick={() => restoreManual([...selected])} disabled={busy}>Remettre à traiter</Button>}
          {!readOnlyPlans && tab === 'NON_CONCERNEE' && <Button variant="ghost" onClick={() => void restoreNotConcerned([...selected])} disabled={busy}>Remettre à qualifier</Button>}
          {isScopeTab && isManager && <Button onClick={() => void reintegrateMany([...selected])} disabled={busy}>Réintégrer au périmètre</Button>}
          <Button variant="ghost" onClick={() => setSelected(new Set())}>Tout désélectionner</Button>
        </div>
      )}

      {err && <Notice tone="error">{err}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {loading || (ordersLoading && rows.length === 0) ? <p className="text-sm text-muted-foreground">Chargement des commandes…</p> : isManager && sectorSel.length === 0 && operatorSel.length === 0 ? (
        <p className="text-sm text-muted-foreground">Choisissez un ou plusieurs secteurs (ou un chargé) pour afficher les commandes.</p>
      ) : list.length === 0 ? (
        <Card className="p-0">
          <EmptyState
            icon={isTrashView ? Trash2 : Inbox}
            title={isTrashView ? 'La corbeille est vide.' : 'Aucune commande dans cette vue pour cette période.'}
            hint="Essayez une période plus longue ou modifiez les filtres."
          />
        </Card>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-sm">
            <span className="text-muted-foreground">Regrouper :</span>
            {GROUPINGS.map((g) => (
              <button key={g.key} type="button" onClick={() => setView({ regroupement: g.key === 'NONE' ? undefined : g.key })} aria-pressed={grouping === g.key}
                className={`rounded-md border px-2.5 py-1 text-xs ${grouping === g.key ? 'border-primary bg-primary/10 font-semibold text-foreground' : 'border-border text-muted-foreground hover:text-foreground'}`}>
                {g.label}
              </button>
            ))}
            {groupKeys.length > 0 && (
              <button type="button" onClick={toggleAllGroups} className="rounded-md border border-border px-2.5 py-1 text-xs hover:text-foreground">
                {allGroupsOpen ? 'Tout plier' : 'Tout déplier'}
              </button>
            )}
            {legendItems.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                {legendItems.map((l) => (
                  <span key={l.label}><span className={`mr-1 inline-block h-2 w-2 rounded-sm ${l.swatch}`} />{l.label}</span>
                ))}
              </div>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {sansContact.length > 0 && (
                <Bubble tone="warn" label={`${sansContact.length} fiche${sansContact.length > 1 ? 's' : ''} à compléter`}>
                  <p>{sansContact.length} fiche(s) créée(s) ou envoyée(s) dont la personne à alerter n’est pas complète ({sansContactCodes.join(', ')}).</p>
                  <p className="mt-2 text-muted-foreground">Le PDF affiche alors « Responsable d’intervention ». Complétez l’identité (Administration › Utilisateurs et chargés ou Vérifier mes infos).</p>
                </Bubble>
              )}
              <span className="text-xs text-muted-foreground">Cliquez sur un en-tête pour trier</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/60 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  {(SELECTABLE.includes(tab) || isScopeTab) && (
                    <th className="px-3 py-2"><input type="checkbox" aria-label="Tout sélectionner" checked={allChecked} onChange={toggleAll} /></th>
                  )}
                  {sortTh('order_number', 'Commande')}
                  {sortTh('company', 'Entreprise')}
                  {sortTh('address', 'Adresse')}
                  {sortTh('nature', 'Nature / description')}
                  {sortTh('lot', 'Lot')}
                  {isManager && sortTh('operator', 'Chargé')}
                  {sortTh('status', 'Statut')}
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              {sections.map((sec, si) => (
              <tbody key={si} className="divide-y divide-border">
                {sec.group != null && groupRow(sec.group)}
                {(sec.group == null || openGroups.has(sec.group)) && sec.rows.map((o) => {
                  const sg = suggestions.get(o.order_number)
                  const assigned = o.nature_id != null
                  const canSelect = canSelectOrder(o)
                  const companyName = o.isis_code ? companies.get(o.isis_code)?.name : null
                  return (
                    <tr key={o.order_number} className={`align-top ${rowTone(o) || 'hover:bg-muted/30'}`}>
                      {(SELECTABLE.includes(tab) || isScopeTab) && (
                        <td className="px-3 py-2.5">
                          {canSelect && <input type="checkbox" aria-label={`Sélectionner ${o.order_number}`}
                            checked={selected.has(o.order_number)} onChange={() => toggle(o.order_number)} />}
                        </td>
                      )}
                      <td className="px-3 py-2.5">
                        <div className="font-mono text-xs font-medium">{o.order_number}</div>
                        <div className={`whitespace-nowrap text-[11px] ${isOverdue(o) ? 'font-semibold text-red-600' : 'text-muted-foreground'}`} title={isOverdue(o) ? 'Plus d’un mois sans action' : undefined}>{o.order_date ?? '—'}</div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm">{companyName ?? o.isis_code ?? '—'}</span>
                          {o.isis_code && (
                            <IconButton icon={Info} label="Informations sur l’entreprise" onClick={() => setCompanyFor(o.isis_code)} />
                          )}
                        </div>
                        {o.isis_code && companyName && <div className="font-mono text-[11px] text-muted-foreground">{o.isis_code}</div>}
                      </td>
                      <td className="px-3 py-2.5">{[addressOf(o), o.city].filter(Boolean).join(', ') || '—'}</td>
                      <td className="max-w-md px-3 py-2.5">
                        <div>{o.nature_text ?? '—'}</div>
                        {o.description && <div className="line-clamp-2 text-xs text-muted-foreground">{o.description}</div>}
                        {sg?.nature && (
                          <div className={`mt-1 text-xs ${assigned ? 'text-foreground' : sg.confident ? 'text-muted-foreground' : 'text-amber-700'}`}>
                            {assigned ? 'Nature : ' : sg.confident ? 'Suggestion : ' : 'À confirmer : '}{sg.nature}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        {(() => {
                          const info = lotInfoOf(o)
                          return (
                            <span className="inline-flex items-center gap-1.5">
                              {info.codes.length ? lotNameOf(info.codes) : <span className="text-muted-foreground">—</span>}
                              {info.toConfirm && <ConfirmDot reason={info.reason} />}
                            </span>
                          )
                        })()}
                      </td>
                      {isManager && <td className="px-3 py-2.5">{o.operator_code ?? '—'}</td>}
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {isTrashView && <Badge tone="warn">Corbeille</Badge>}
                          {o.scope_status === 'IN_SCOPE' && <Badge tone={o.plan_status === 'A_ENVOYER' ? 'ok' : 'default'}>{STATUS_LABEL[o.plan_status]}</Badge>}
                          {o.scope_status === 'OUT_OF_SCOPE' && <Badge tone="warn">{o.scope_override ? 'Exclue manuellement' : o.exclusion_rule_id ? 'Règle d’exclusion' : 'Règle de périmètre'}</Badge>}
                          {o.scope_override && <Badge tone="warn">Forcé</Badge>}
                          {o.scope_request_status === 'EN_ATTENTE' && <Badge tone="warn">Exclusion en attente</Badge>}
                          {o.naac_code && <Badge>{o.naac_code}</Badge>}
                        </div>
                        {(dates.get(o.order_number)?.drafted || dates.get(o.order_number)?.sent) && (
                          <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                            {dates.get(o.order_number)?.drafted && <div>Rédigée le {fmtDate(dates.get(o.order_number)!.drafted!)}</div>}
                            {dates.get(o.order_number)?.sent && <div>Envoyée le {fmtDate(dates.get(o.order_number)!.sent!)}</div>}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5 whitespace-nowrap">
                          {isTrashView ? (
                            isManager && <IconButton icon={RotateCcw} label="Restaurer" onClick={() => setTrashedState([o.order_number], false)} disabled={busy} />
                          ) : (
                            <>
                              {!readOnlyPlans && o.scope_status === 'IN_SCOPE' && o.plan_status === 'NON_QUALIFIEE' && (
                                <>
                                  <Button onClick={() => setWizard({ orders: [o], mode: 'create' })} disabled={!ref}>Créer la fiche</Button>
                                  {!readOnlyPlans && <IconButton icon={Ban} label="Demander l’exclusion" onClick={() => setActionOrder(o)} />}
                                </>
                              )}
                              {o.scope_status === 'IN_SCOPE' && o.plan_status === 'A_ENVOYER' && (
                                <>
                                  <IconButton icon={Eye} label="Prévisualiser la fiche" onClick={() => void previewSheet(o)} />
                                  <IconButton icon={Mail} label="Envoyer par mail" onClick={() => { setMailMode('envoi'); setMailOrder(o) }} disabled={busy} />
                                  <RowMenu items={[
                                    ...(readOnlyPlans ? [] : [{ label: 'Modifier la fiche', icon: Pencil, onClick: () => void editSheet(o), disabled: busy || !ref }]),
                                    { label: 'Télécharger le PDF', icon: Download, onClick: () => void downloadSheet(o) },
                                    ...(readOnlyPlans ? [] : [{ label: 'Éditeur avancé', icon: SlidersHorizontal, onClick: () => onOpen(o) }]),
                                    ...(readOnlyPlans ? [] : [{ label: 'Demander l’exclusion', icon: Ban, onClick: () => setActionOrder(o) }]),
                                    ...(isManager ? [{ label: 'Mettre à la corbeille', icon: Trash2, onClick: () => setTrashedState([o.order_number], true), disabled: busy, danger: true }] : []),
                                  ]} />
                                </>
                              )}
                              {o.scope_status === 'IN_SCOPE' && o.plan_status === 'EN_ATTENTE_RETOUR' && (
                                <>
                                  <IconButton icon={Eye} label="Prévisualiser la fiche" onClick={() => void previewSheet(o)} />
                                  <IconButton icon={Send} label="Relancer l’entreprise" onClick={() => { setMailMode('relance'); setMailOrder(o) }} disabled={busy} />
                                  {!readOnlyPlans && <IconButton icon={CheckCheck} label="Marquer comme reçu" onClick={() => returnReceived(o)} disabled={busy} />}
                                  <RowMenu items={[
                                    { label: 'Télécharger le PDF', icon: Download, onClick: () => void downloadSheet(o) },
                                    ...(readOnlyPlans ? [] : [{ label: 'Demander l’exclusion', icon: Ban, onClick: () => setActionOrder(o) }]),
                                    ...(isManager ? [{ label: 'Mettre à la corbeille', icon: Trash2, onClick: () => setTrashedState([o.order_number], true), disabled: busy, danger: true }] : []),
                                  ]} />
                                </>
                              )}
                              {o.scope_status === 'IN_SCOPE' && o.plan_status === 'SIGNEE' && (
                                <>
                                  <IconButton icon={Eye} label="Prévisualiser la fiche" onClick={() => void previewSheet(o)} />
                                  <IconButton icon={Archive} label="Archiver" onClick={() => archiveOrder(o)} disabled={busy} />
                                  <RowMenu items={[
                                    { label: 'Télécharger le PDF', icon: Download, onClick: () => void downloadSheet(o) },
                                    ...(readOnlyPlans ? [] : [{ label: 'Demander l’exclusion', icon: Ban, onClick: () => setActionOrder(o) }]),
                                  ]} />
                                </>
                              )}
                              {o.scope_status === 'IN_SCOPE' && o.plan_status !== 'NON_QUALIFIEE' && o.plan_status !== 'A_ENVOYER' && o.plan_status !== 'EN_ATTENTE_RETOUR' && o.plan_status !== 'SIGNEE' && (
                                <RowMenu items={[
                                  { label: 'Télécharger le PDF', icon: Download, onClick: () => void downloadSheet(o) },
                                  ...(readOnlyPlans ? [] : [{ label: 'Demander l’exclusion', icon: Ban, onClick: () => setActionOrder(o) }]),
                                ]} />
                              )}
                              {isManager && o.scope_status === 'OUT_OF_SCOPE' && (
                                <IconButton icon={ArrowRightLeft} label="Réaffecter" onClick={() => setActionOrder(o)} />
                              )}
                              {isManager && o.scope_status === 'OUT_OF_SCOPE' && (
                                <IconButton icon={RotateCcw} label="Réintégrer au périmètre" onClick={() => reintegrate(o)} disabled={busy} />
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              ))}
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-sm">
            <span className="text-muted-foreground">Affichage de {shownRows.length} sur {list.length} commande(s)</span>
            {list.length > limit && (
              <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                Afficher plus ({Math.min(PAGE, list.length - limit)} de plus)
              </Button>
            )}
          </div>
        </div>
      )}

      {mailOrder && (
        <MailDialog
          mode={mailMode}
          order={mailOrder}
          company={companyNameOf(mailOrder.isis_code) || mailOrder.isis_code || ''}
          osEmail={companies.get(mailOrder.isis_code ?? '')?.os_email ?? ''}
          contact={contactFor(contacts, mailOrder)}
          objet={settings.mail_objet ?? DEFAULT_MAIL_OBJET}
          corps={settings.mail_corps ?? DEFAULT_MAIL_CORPS}
          onDownloadPdf={() => downloadSheet(mailOrder)}
          onDone={(m) => { setMailOrder(null); setNotice(m); void load() }}
          onClose={() => setMailOrder(null)}
        />
      )}
      {companyMail && (
        <CompanyMailDialog
          orders={companyMail.orders}
          items={companyMail.items}
          company={companyNameOf(companyMail.orders[0].isis_code) || companyMail.orders[0].isis_code || ''}
          osEmail={companies.get(companyMail.orders[0].isis_code ?? '')?.os_email ?? ''}
          contact={contactFor(contacts, companyMail.orders[0])}
          objet={settings.mail_groupe_objet ?? DEFAULT_GROUP_MAIL_OBJET}
          corps={settings.mail_groupe_corps ?? DEFAULT_GROUP_MAIL_CORPS}
          onDownloadZip={downloadSelectedZip}
          onDone={(m) => { setCompanyMail(null); setSelected(new Set()); setNotice(m); void load() }}
          onClose={() => setCompanyMail(null)}
        />
      )}
      {wizard && ref && (
        <BulkPlanWizard
          orders={wizard.orders}
          initial={wizard.initial}
          lotPrefs={lotPrefs}
          mode={wizard.mode}
          suggestions={suggestions}
          ref={ref}
          companies={companies}
          template={fileTemplate}
          zipTemplate={zipTemplate}
          mailObjet={settings.mail_objet ?? DEFAULT_MAIL_OBJET}
          mailCorps={settings.mail_corps ?? DEFAULT_MAIL_CORPS}
          onClose={() => setWizard(null)}
          onDone={(m) => { setWizard(null); setSelected(new Set()); setNotice(m); void load() }}
        />
      )}
      {actionOrder && (
        <OrderActionDialog
          order={actionOrder}
          canReassign={isManager || (!!profile?.operator_code && actionOrder.operator_code === profile.operator_code)}
          operators={operators}
          onClose={() => setActionOrder(null)}
          onDone={(m) => { setActionOrder(null); setNotice(m); void load() }}
        />
      )}
      {companyFor && (
        <CompanyDialog isis={companyFor} current={companies.get(companyFor)} onClose={() => setCompanyFor(null)}
          onSent={() => { setCompanyFor(null); setNotice('Informations proposées : elles seront validées par le Super Admin.') }} />
      )}
    </div>
  )
}
