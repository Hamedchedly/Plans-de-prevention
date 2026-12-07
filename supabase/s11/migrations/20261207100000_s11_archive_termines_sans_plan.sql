-- Classement automatique en archive des commandes terminées dans le suivi, sans plan de prévention.
-- Source : dernier import SUIVI_BUDGET. Une commande est « terminée » si toutes ses lignes de suivi ont STSC_ETATTRX = 'TERMINES'.
-- Seules les commandes NON_QUALIFIEE (sans plan) sont classées. Réversible via bulk_archive_orders(false).

alter table plans_prevention.orders drop constraint if exists orders_archive_reason_check;
alter table plans_prevention.orders add constraint orders_archive_reason_check
  check (archive_reason in ('MANUEL', 'OBSOLETE', 'ENVOI_SANS_RETOUR', 'SIGNEE_6_MOIS', 'CLASSEE_SANS_PLAN'));

-- Aperçu (p_dry_run = true) ou classement effectif (p_dry_run = false). Réservé au Super Admin.
create or replace function plans_prevention.archive_termines_sans_plan(p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_import uuid;
  v_count int;
  v_result jsonb;
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;

  select i.id into v_import from plans_prevention.imports i
   where i.kind = 'SUIVI_BUDGET' order by i.created_at desc limit 1;
  if v_import is null then raise exception 'Aucun import de suivi budgétaire'; end if;

  create temporary table if not exists _termines_sans_plan (order_number text primary key) on commit drop;
  truncate _termines_sans_plan;
  insert into _termines_sans_plan (order_number)
  select b.order_number
    from plans_prevention.budget_tracking b
   where b.import_id = v_import and b.order_number is not null
   group by b.order_number
  having count(*) = count(*) filter (where b.raw->>'STSC_ETATTRX' = 'TERMINES');

  select jsonb_build_object(
    'dry_run', coalesce(p_dry_run, true),
    'import_id', v_import,
    'total', (select count(*) from plans_prevention.orders o
               join _termines_sans_plan t on t.order_number = o.order_number
              where o.trashed_at is null and not o.kpi_excluded and o.plan_status = 'NON_QUALIFIEE'),
    'par_charge', (select coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'n', c.n) order by c.code), '[]'::jsonb)
                     from (select o.operator_code as code, count(*) as n
                             from plans_prevention.orders o
                             join _termines_sans_plan t on t.order_number = o.order_number
                            where o.trashed_at is null and not o.kpi_excluded and o.plan_status = 'NON_QUALIFIEE'
                            group by o.operator_code) c)
  ) into v_result;

  if coalesce(p_dry_run, true) then
    return v_result;
  end if;

  update plans_prevention.orders o
     set archived_from_status = o.plan_status,
         plan_status = 'ARCHIVEE',
         archive_reason = 'CLASSEE_SANS_PLAN',
         kpi_excluded = true,
         updated_at = now()
   where o.trashed_at is null and not o.kpi_excluded and o.plan_status = 'NON_QUALIFIEE'
     and o.order_number in (select order_number from _termines_sans_plan);
  get diagnostics v_count = row_count;

  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), 'ORDERS_ARCHIVED_TERMINEES_SANS_PLAN', 'orders', null,
          jsonb_build_object('import_id', v_import, 'nombre', v_count));

  return v_result || jsonb_build_object('archived', v_count);
end $$;

revoke execute on function plans_prevention.archive_termines_sans_plan(boolean) from public, anon;
grant execute on function plans_prevention.archive_termines_sans_plan(boolean) to authenticated;

-- Le désarchivage en lot rétablit aussi les commandes classées sans plan (même comportement que MANUEL).
create or replace function plans_prevention.bulk_archive_orders(p_orders text[], p_archive boolean)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not plans_prevention.is_manager() then raise exception 'Réservé au Responsable ou au Super Admin'; end if;
  if p_orders is null or cardinality(p_orders) = 0 then return 0; end if;

  if p_archive then
    update plans_prevention.orders o
       set archived_from_status = o.plan_status, plan_status = 'ARCHIVEE', archive_reason = 'MANUEL',
           kpi_excluded = true, updated_at = now()
     where o.order_number = any(p_orders) and not o.kpi_excluded;
  else
    update plans_prevention.orders o
       set plan_status = case when o.plan_status = 'ARCHIVEE' and o.archive_reason in ('MANUEL', 'CLASSEE_SANS_PLAN')
                              then coalesce(o.archived_from_status, 'NON_QUALIFIEE') else o.plan_status end,
           archive_reason = case when o.plan_status = 'ARCHIVEE' and o.archive_reason in ('MANUEL', 'CLASSEE_SANS_PLAN')
                                 then null else o.archive_reason end,
           archived_from_status = null, kpi_excluded = false, updated_at = now()
     where o.order_number = any(p_orders) and o.kpi_excluded;
  end if;
  get diagnostics n = row_count;

  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), case when p_archive then 'ORDERS_ARCHIVED' else 'ORDERS_UNARCHIVED' end, 'orders', null,
          jsonb_build_object('count', n, 'orders', p_orders));
  return n;
end $$;

revoke execute on function plans_prevention.bulk_archive_orders(text[], boolean) from public, anon;
grant execute on function plans_prevention.bulk_archive_orders(text[], boolean) to authenticated;
