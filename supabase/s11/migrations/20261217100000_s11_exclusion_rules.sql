-- Règles d'exclusion du périmètre : entreprises sous marché de base, mots-clés du libellé (PMR…).
-- Appliquées à la demande (aperçu puis application). Une commande exclue garde la référence de sa règle :
-- le recalcul NAAC (à l'import) la laisse hors périmètre. Seules les commandes sans plan (NON_QUALIFIEE) sont exclues.
-- Les commandes forcées à la main (scope_override) ne sont jamais touchées.

create table if not exists plans_prevention.exclusion_rules (
  id bigserial primary key,
  kind text not null check (kind in ('ENTREPRISE', 'MOT_CLE')),
  value text not null check (length(trim(value)) > 0),
  motif text,
  active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, value)
);

alter table plans_prevention.exclusion_rules enable row level security;
drop policy if exists exclusion_rules_read on plans_prevention.exclusion_rules;
create policy exclusion_rules_read on plans_prevention.exclusion_rules
  for select to authenticated using (plans_prevention.is_active_user());
grant select on plans_prevention.exclusion_rules to authenticated;

alter table plans_prevention.orders
  add column if not exists exclusion_rule_id bigint references plans_prevention.exclusion_rules(id);

-- Ajout ou mise à jour d'une règle (réactivée si elle existait).
create or replace function plans_prevention.save_exclusion_rule(p_kind text, p_value text, p_motif text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;
  insert into plans_prevention.exclusion_rules (kind, value, motif)
  values (p_kind, trim(p_value), nullif(trim(coalesce(p_motif, '')), ''))
  on conflict (kind, value) do update
     set motif = excluded.motif, active = true, updated_at = now()
  returning id into v_id;
  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), 'EXCLUSION_RULE_SAVED', 'exclusion_rules', v_id::text,
          jsonb_build_object('kind', p_kind, 'value', trim(p_value), 'motif', p_motif));
  return v_id;
end $$;

-- Désactivation ou réactivation. Les commandes ne bougent qu'à la prochaine application.
create or replace function plans_prevention.set_exclusion_rule_active(p_id bigint, p_active boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;
  update plans_prevention.exclusion_rules set active = p_active, updated_at = now() where id = p_id;
  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), 'EXCLUSION_RULE_ACTIVE', 'exclusion_rules', p_id::text, jsonb_build_object('active', p_active));
end $$;

-- Recalcul NAAC : une commande portant une règle d'exclusion reste hors périmètre.
create or replace function plans_prevention.apply_scope_rules()
returns integer language plpgsql security definer set search_path = '' as $function$
declare n int; v_include text[]; v_exclude text[]; v_has_include boolean; v_has_exclude boolean;
begin
  if not plans_prevention.is_manager() then raise exception 'Réservé aux responsables'; end if;
  select coalesce(array_agg(distinct v), '{}'), count(*) > 0 into v_include, v_has_include
    from plans_prevention.scope_rules r, unnest(r.values) v where r.active and r.mode = 'INCLUDE';
  select coalesce(array_agg(distinct v), '{}'), count(*) > 0 into v_exclude, v_has_exclude
    from plans_prevention.scope_rules r, unnest(r.values) v where r.active and r.mode = 'EXCLUDE';
  update plans_prevention.orders o
     set scope_status = case
       when o.exclusion_rule_id is not null then 'OUT_OF_SCOPE'
       when v_has_include then (case when o.naac_code = any(v_include) then 'IN_SCOPE' else 'OUT_OF_SCOPE' end)
       when v_has_exclude then (case when o.naac_code = any(v_exclude) then 'OUT_OF_SCOPE' else 'IN_SCOPE' end)
       else 'IN_SCOPE' end,
         updated_at = now()
   where not o.scope_override;
  get diagnostics n = row_count;
  return n;
end $function$;

-- Aperçu (p_dry_run = true) ou application des règles actives.
-- Retour : par règle, le nombre de commandes à exclure ; le nombre à réintégrer (règle retirée) ; les commandes avec plan laissées en place.
create or replace function plans_prevention.apply_exclusion_rules(p_dry_run boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_excluded int := 0;
  v_reintegrated int := 0;
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;

  create temporary table if not exists _exclusion_target (order_number text primary key, rule_id bigint) on commit drop;
  truncate _exclusion_target;
  -- première règle (la plus ancienne) qui correspond, sur les commandes sans plan, non forcées, non purgées
  insert into _exclusion_target (order_number, rule_id)
  select distinct on (o.order_number) o.order_number, r.id
    from plans_prevention.orders o
    join plans_prevention.exclusion_rules r on r.active and (
         (r.kind = 'ENTREPRISE' and o.isis_code = r.value)
      or (r.kind = 'MOT_CLE' and position(lower(r.value) in lower(coalesce(o.nature_text, '') || ' ' || coalesce(o.description, ''))) > 0))
   where o.purged_at is null and not o.scope_override and o.plan_status = 'NON_QUALIFIEE'
   order by o.order_number, r.id;

  select jsonb_build_object(
    'dry_run', coalesce(p_dry_run, true),
    'par_regle', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'value', r.value, 'motif', r.motif,
                     'a_exclure', (select count(*) from _exclusion_target t join plans_prevention.orders o on o.order_number = t.order_number
                                    where t.rule_id = r.id and o.exclusion_rule_id is distinct from r.id),
                     'deja_exclues', (select count(*) from _exclusion_target t join plans_prevention.orders o on o.order_number = t.order_number
                                    where t.rule_id = r.id and o.exclusion_rule_id = r.id),
                     'avec_plan', (select count(*) from plans_prevention.orders o
                                    where o.purged_at is null and o.plan_status <> 'NON_QUALIFIEE'
                                      and ((r.kind = 'ENTREPRISE' and o.isis_code = r.value)
                                        or (r.kind = 'MOT_CLE' and position(lower(r.value) in lower(coalesce(o.nature_text, '') || ' ' || coalesce(o.description, ''))) > 0))))
                     order by r.kind, r.value), '[]'::jsonb)
                    from plans_prevention.exclusion_rules r where r.active),
    'a_reintegrer', (select count(*) from plans_prevention.orders o
                      where o.exclusion_rule_id is not null and not exists (select 1 from _exclusion_target t where t.order_number = o.order_number))
  ) into v_result;

  if coalesce(p_dry_run, true) then
    return v_result;
  end if;

  -- réintégration : la règle n'est plus active ou ne correspond plus (ou la commande a un plan)
  update plans_prevention.orders o
     set exclusion_rule_id = null, updated_at = now()
   where o.exclusion_rule_id is not null
     and not exists (select 1 from _exclusion_target t where t.order_number = o.order_number);
  get diagnostics v_reintegrated = row_count;

  update plans_prevention.orders o
     set exclusion_rule_id = t.rule_id, updated_at = now()
    from _exclusion_target t
   where t.order_number = o.order_number and o.exclusion_rule_id is distinct from t.rule_id;
  get diagnostics v_excluded = row_count;

  perform plans_prevention.apply_scope_rules();

  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), 'EXCLUSION_RULES_APPLIED', 'orders', null,
          jsonb_build_object('exclues', v_excluded, 'reintegrees', v_reintegrated));

  return v_result || jsonb_build_object('exclues', v_excluded, 'reintegrees', v_reintegrated);
end $$;

revoke execute on function plans_prevention.save_exclusion_rule(text, text, text) from public, anon;
revoke execute on function plans_prevention.set_exclusion_rule_active(bigint, boolean) from public, anon;
revoke execute on function plans_prevention.apply_exclusion_rules(boolean) from public, anon;
revoke execute on function plans_prevention.apply_scope_rules() from public, anon;
grant execute on function plans_prevention.save_exclusion_rule(text, text, text) to authenticated;
grant execute on function plans_prevention.set_exclusion_rule_active(bigint, boolean) to authenticated;
grant execute on function plans_prevention.apply_exclusion_rules(boolean) to authenticated;
grant execute on function plans_prevention.apply_scope_rules() to authenticated;
