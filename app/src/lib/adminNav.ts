/** Pages de l'administration, regroupées sur deux niveaux (groupe > page). Source unique pour la barre latérale et la page. */
export type AdminPageKey =
  | 'import' | 'donnees' | 'archivage' | 'corbeille' | 'perimetre' | 'marches' | 'mots-cles' | 'referentiels' | 'entreprises'
  | 'alertes' | 'controles' | 'validations' | 'tracabilite' | 'communications'
  | 'modeles' | 'fichiers' | 'utilisateurs'

export type AdminPage = { key: AdminPageKey; label: string; superOnly: boolean }
export type AdminGroup = { label: string; pages: AdminPage[] }

export const ADMIN_GROUPS: AdminGroup[] = [
  {
    label: 'Données',
    pages: [
      { key: 'import', label: 'Import Excel', superOnly: false },
      { key: 'donnees', label: 'Base de données', superOnly: true },
      { key: 'referentiels', label: 'Référentiels', superOnly: true },
    ],
  },
  {
    label: 'Règles',
    pages: [
      { key: 'perimetre', label: 'Périmètre NAAC', superOnly: true },
      { key: 'marches', label: 'Entreprises sous marché', superOnly: true },
      { key: 'mots-cles', label: 'Mots-clés exclus', superOnly: true },
    ],
  },
  {
    label: 'Archivage',
    pages: [
      { key: 'archivage', label: 'Archivage et purge', superOnly: false },
      { key: 'corbeille', label: 'Corbeille', superOnly: false },
    ],
  },
  {
    label: 'Contrôle',
    pages: [
      { key: 'alertes', label: 'Alertes', superOnly: false },
      { key: 'controles', label: 'Commandes à contrôler', superOnly: false },
      { key: 'validations', label: 'Validations', superOnly: true },
      { key: 'entreprises', label: 'Entreprises', superOnly: true },
      { key: 'tracabilite', label: 'Traçabilité', superOnly: true },
    ],
  },
  {
    label: 'Paramétrage',
    pages: [
      { key: 'communications', label: 'Communications', superOnly: false },
      { key: 'modeles', label: 'Modèles mail et PDF', superOnly: true },
      { key: 'fichiers', label: 'Fichiers de fiches', superOnly: true },
      { key: 'utilisateurs', label: 'Utilisateurs et chargés', superOnly: false },
    ],
  },
]

/** Groupes et pages visibles pour un rôle (les pages « super admin » sont masquées aux responsables). */
export function visibleAdminGroups(isSuper: boolean): AdminGroup[] {
  return ADMIN_GROUPS
    .map((g) => ({ ...g, pages: g.pages.filter((p) => !p.superOnly || isSuper) }))
    .filter((g) => g.pages.length > 0)
}

export function isAdminPageKey(s: string): s is AdminPageKey {
  return ADMIN_GROUPS.some((g) => g.pages.some((p) => p.key === s))
}

export function adminPageLabel(key: string): string {
  return ADMIN_GROUPS.flatMap((g) => g.pages).find((p) => p.key === key)?.label ?? 'Administration'
}
