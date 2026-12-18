-- Contrôle des règles d'exclusion : liste des commandes derrière chaque chiffre de l'aperçu,
-- et action sur une sélection (exclure, ou garder dans le périmètre).

-- Première règle active (la plus ancienne) qui correspond à une entreprise et à un texte de commande.
create or replace function plans_prevention.exclusion_first_rule(p_isis text, p_text text)
returns bigint language sql stable security definer set search_path = '' as $$
  select r.id from plans_prevention.exclusion_rules r
   where r.active and ((r.kind = 'ENTREPRISE' and p_isis = r.value)
      or (r.kind = 'MOT_CLE' and position(lower(r.value) in lower(coalesce(p_text, ''))) > 0))
   order by r.id limit 1
$$;

-- Une règle correspond-elle à la commande (sans tenir compte des autres règles) ?
create or replace function plans_prevention.exclusion_rule_matches(p_rule bigint, p_isis text, p_text text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from plans_prevention.exclusion_rules r
   where r.id = p_rule and ((r.kind = 'ENTREPRISE' and p_isis = r.value)
      or (r.kind = 'MOT_CLE' and position(lower(r.value) in lower(coalesce(p_text, ''))) > 0)))
$$;

-- Commandes d'une catégorie de l'aperçu : A_EXCLURE, DEJA_EXCLUES, AVEC_PLAN (par règle), A_REINTEGRER (p_rule ignoré).
create or replace function plans_prevention.exclusion_rule_orders(p_rule bigint, p_category text)
returns setof plans_prevention.orders language plpgsql stable security definer set search_path = '' as $$
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;
  if p_category = 'A_REINTEGRER' then
    return query select o.* from plans_prevention.orders o
     where o.exclusion_rule_id is not null
       and (o.purged_at is not null or o.scope_override or o.plan_status <> 'NON_QUALIFIEE'
            or plans_prevention.exclusion_first_rule(o.isis_code, coalesce(o.nature_text, '') || ' ' || coalesce(o.description, '')) is null)
     order by o.order_date desc;
  elsif p_category = 'AVEC_PLAN' then
    return query select o.* from plans_prevention.orders o
     where o.purged_at is null and o.plan_status <> 'NON_QUALIFIEE'
       and plans_prevention.exclusion_rule_matches(p_rule, o.isis_code, coalesce(o.nature_text, '') || ' ' || coalesce(o.description, ''))
     order by o.order_date desc;
  elsif p_category in ('A_EXCLURE', 'DEJA_EXCLUES') then
    return query select o.* from plans_prevention.orders o
     where o.purged_at is null and not o.scope_override and o.plan_status = 'NON_QUALIFIEE'
       and plans_prevention.exclusion_first_rule(o.isis_code, coalesce(o.nature_text, '') || ' ' || coalesce(o.description, '')) = p_rule
       and (case when p_category = 'A_EXCLURE' then o.exclusion_rule_id is distinct from p_rule else o.exclusion_rule_id = p_rule end)
     order by o.order_date desc;
  else
    raise exception 'Catégorie inconnue : %', p_category;
  end if;
end $$;

-- Action sur une sélection : EXCLURE (passe hors périmètre avec la règle), GARDER (reste dans le périmètre, forcée à la main).
create or replace function plans_prevention.exclusion_orders_action(p_rule bigint, p_orders text[], p_action text)
returns integer language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not plans_prevention.is_super_admin() then raise exception 'Réservé au Super Admin'; end if;
  if p_orders is null or cardinality(p_orders) = 0 then return 0; end if;
  if p_action = 'EXCLURE' then
    if p_rule is null then raise exception 'Règle manquante'; end if;
    update plans_prevention.orders o
       set exclusion_rule_id = p_rule, scope_status = 'OUT_OF_SCOPE', updated_at = now()
     where o.order_number = any(p_orders) and o.purged_at is null and not o.scope_override and o.plan_status = 'NON_QUALIFIEE';
  elsif p_action = 'GARDER' then
    update plans_prevention.orders o
       set exclusion_rule_id = null, scope_status = 'IN_SCOPE', scope_override = true, updated_at = now()
     where o.order_number = any(p_orders) and o.purged_at is null;
  else
    raise exception 'Action inconnue : %', p_action;
  end if;
  get diagnostics n = row_count;
  insert into plans_prevention.audit_logs (actor_user_id, action, entity, entity_id, payload)
  values (auth.uid(), 'EXCLUSION_ORDERS_' || p_action, 'orders', null,
          jsonb_build_object('rule', p_rule, 'nombre', n, 'orders', p_orders));
  return n;
end $$;

revoke execute on function plans_prevention.exclusion_first_rule(text, text) from public, anon;
revoke execute on function plans_prevention.exclusion_rule_matches(bigint, text, text) from public, anon;
revoke execute on function plans_prevention.exclusion_rule_orders(bigint, text) from public, anon;
revoke execute on function plans_prevention.exclusion_orders_action(bigint, text[], text) from public, anon;
grant execute on function plans_prevention.exclusion_rule_orders(bigint, text) to authenticated;
grant execute on function plans_prevention.exclusion_orders_action(bigint, text[], text) to authenticated;
