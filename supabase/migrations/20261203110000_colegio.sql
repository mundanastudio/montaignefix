-- /colegio: solicitudes de material (LZ-xxxx), circulares y autorizaciones de salida.
-- Acceso: PIN de colegio (1704 alta / 0110 consulta) para material y circulares;
-- código por correo para autorizaciones. Todo lo usa solo service_role (Edge Functions).
-- Circulares y autorizaciones se borran a los 12 meses (report-tick, cada hora).

-- ---------------------------------------------------------------------------
-- Accesos: tipos de intento, avisos de bloqueo y versiones de sesión
-- ---------------------------------------------------------------------------
do $$
declare
  v_name text;
begin
  for v_name in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'montaigne_fix'
      and rel.relname in ('login_attempts', 'security_notices')
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%kind%'
  loop
    if exists (
      select 1 from pg_constraint c join pg_class r on r.oid = c.conrelid
      where c.conname = v_name and r.relname = 'login_attempts'
    ) then
      execute format('alter table montaigne_fix.login_attempts drop constraint %I', v_name);
    else
      execute format('alter table montaigne_fix.security_notices drop constraint %I', v_name);
    end if;
  end loop;
end;
$$;

alter table montaigne_fix.login_attempts
  add constraint login_attempts_kind_check
  check (kind in ('pin', 'password', 'colegio', 'codigo'));

alter table montaigne_fix.security_notices
  add constraint security_notices_kind_check
  check (kind in ('pin_lock', 'password_lock', 'ticket_flood', 'colegio_lock', 'codigo_lock'));

insert into montaigne_fix.session_versions (credential)
values ('colegio-alta'), ('colegio-consulta')
on conflict (credential) do nothing;

do $$
declare
  v_name text;
begin
  for v_name in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'montaigne_fix'
      and rel.relname = 'email_log'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%kind%'
  loop
    execute format('alter table montaigne_fix.email_log drop constraint %I', v_name);
  end loop;
end;
$$;

alter table montaigne_fix.email_log
  add constraint email_log_kind_check
  check (kind in (
    'nuevo', 'recibido', 'resuelto', 'cerrado', 'rechazado', 'duplicado', 'prueba', 'informe', 'aviso',
    'asignado', 'material', 'material_comprado', 'circular', 'codigo'
  ));

-- ---------------------------------------------------------------------------
-- Solicitudes de material LZ-0001
-- ---------------------------------------------------------------------------
create sequence montaigne_fix.material_request_code_seq start 1;

create function montaigne_fix.next_material_request_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'LZ-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end
  from (select nextval('montaigne_fix.material_request_code_seq') as n) s;
$$;

create table montaigne_fix.material_requests (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique default montaigne_fix.next_material_request_code(),
  requester_name   text not null check (char_length(btrim(requester_name)) between 1 and 120),
  requester_email  text not null check (char_length(requester_email) between 3 and 254),
  place            text check (place is null or char_length(place) <= 200),
  reason           text check (reason is null or char_length(reason) <= 500),
  created_at       timestamptz not null default now(),
  done_notified_at timestamptz
);

comment on table montaigne_fix.material_requests is
  'Solicitudes de material desde /colegio/materiales. Sus artículos van en shopping_items (request_id).';

alter table montaigne_fix.shopping_items
  alter column ticket_id drop not null,
  alter column requested_by drop not null,
  add column if not exists request_id uuid references montaigne_fix.material_requests (id) on delete cascade,
  add column if not exists quantity int not null default 1 check (quantity between 1 and 999);

alter table montaigne_fix.shopping_items
  add constraint shopping_items_owner check ((ticket_id is null) <> (request_id is null)),
  add constraint shopping_items_ticket_requester check (ticket_id is null or requested_by is not null);

create index shopping_items_request_idx on montaigne_fix.shopping_items (request_id);

create function montaigne_fix.material_request_title(p_place text, p_reason text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select concat_ws(' - ', nullif(btrim(p_place), ''), nullif(btrim(p_reason), ''), nullif(btrim(p_name), ''));
$$;

create function montaigne_fix.create_material_request(
  p_name text,
  p_email text,
  p_place text,
  p_reason text,
  p_items jsonb
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_id uuid;
  v_code text;
  v_created timestamptz;
  v_item jsonb;
  v_desc text;
  v_qty int;
  v_added int := 0;
begin
  if btrim(coalesce(p_name, '')) = '' then
    raise exception 'MF: Escribe tu nombre.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'MF: Añade al menos un material.';
  end if;
  if jsonb_array_length(p_items) > 40 then
    raise exception 'MF: Puedes pedir hasta 40 materiales a la vez.';
  end if;

  insert into montaigne_fix.material_requests (requester_name, requester_email, place, reason)
  values (
    btrim(p_name),
    lower(btrim(p_email)),
    nullif(btrim(coalesce(p_place, '')), ''),
    nullif(btrim(coalesce(p_reason, '')), '')
  )
  returning id, code, created_at into v_id, v_code, v_created;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_desc := btrim(coalesce(v_item ->> 'description', ''));
    if v_desc = '' then
      continue;
    end if;
    if char_length(v_desc) > 200 then
      raise exception 'MF: Cada material puede tener como máximo 200 caracteres.';
    end if;
    begin
      v_qty := coalesce((v_item ->> 'quantity')::int, 1);
    exception when others then
      raise exception 'MF: La cantidad tiene que ser un número.';
    end;
    if v_qty < 1 or v_qty > 999 then
      raise exception 'MF: La cantidad tiene que estar entre 1 y 999.';
    end if;
    insert into montaigne_fix.shopping_items (request_id, description, quantity)
    values (v_id, v_desc, v_qty);
    v_added := v_added + 1;
  end loop;

  if v_added = 0 then
    raise exception 'MF: Añade al menos un material.';
  end if;

  return jsonb_build_object('id', v_id, 'code', v_code, 'createdAt', v_created);
end;
$$;

-- Comprar / deshacer / borrar / editar: los artículos LZ no tienen parte, así que no dejan evento.
create or replace function montaigne_fix.admin_mark_purchased(p_actor uuid, p_ids uuid[])
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item record;
  v_changed int := 0;
  v_done jsonb;
begin
  v_name := montaigne_fix.assert_manager(p_actor);

  if p_ids is null or cardinality(p_ids) = 0 then
    raise exception 'MF: Selecciona al menos un artículo.';
  end if;
  if cardinality(p_ids) > 100 then
    raise exception 'MF: Puedes marcar hasta 100 artículos a la vez.';
  end if;

  for v_item in
    update montaigne_fix.shopping_items
    set status = 'comprado', purchased_by = p_actor, purchased_at = now()
    where id = any (p_ids) and status = 'pendiente'
    returning id, ticket_id, description
  loop
    if v_item.ticket_id is not null then
      insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value, new_value)
      values (v_item.ticket_id, 'material_comprado', p_actor, v_name, 'pendiente', v_item.description);
    end if;
    v_changed := v_changed + 1;
  end loop;

  -- Solicitudes LZ que acaban de quedar completas: se reclaman aquí para avisar una sola vez.
  with done as (
    update montaigne_fix.material_requests r
    set done_notified_at = now()
    where r.done_notified_at is null
      and r.id in (
        select i.request_id from montaigne_fix.shopping_items i
        where i.id = any (p_ids) and i.request_id is not null
      )
      and not exists (
        select 1 from montaigne_fix.shopping_items i
        where i.request_id = r.id and i.status = 'pendiente'
      )
    returning r.id
  )
  select coalesce(jsonb_agg(id), '[]'::jsonb) into v_done from done;

  return montaigne_fix.ticket_counts() || jsonb_build_object('changed', v_changed, 'completedRequests', v_done);
end;
$$;

create or replace function montaigne_fix.admin_unmark_purchased(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item montaigne_fix.shopping_items%rowtype;
begin
  v_name := montaigne_fix.assert_manager(p_actor);

  select * into v_item
  from montaigne_fix.shopping_items
  where id = p_id
  for update;

  if not found or v_item.status <> 'comprado' then
    raise exception 'MF: Ese artículo no está comprado.';
  end if;
  if v_item.purchased_at < now() - interval '30 days' then
    raise exception 'MF: Solo se puede deshacer una compra de los últimos 30 días.';
  end if;

  update montaigne_fix.shopping_items
  set status = 'pendiente', purchased_by = null, purchased_at = null
  where id = p_id;

  if v_item.ticket_id is not null then
    insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value, new_value)
    values (v_item.ticket_id, 'material_repuesto', p_actor, v_name, v_item.description, 'pendiente');
  end if;

  return montaigne_fix.ticket_counts();
end;
$$;

create or replace function montaigne_fix.admin_delete_material(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item montaigne_fix.shopping_items%rowtype;
begin
  v_name := montaigne_fix.assert_manager(p_actor);

  select * into v_item
  from montaigne_fix.shopping_items
  where id = p_id
  for update;

  if not found or v_item.status <> 'pendiente' then
    raise exception 'MF: Solo se puede borrar un artículo que siga pendiente.';
  end if;

  if v_item.ticket_id is not null then
    insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value)
    values (v_item.ticket_id, 'material_borrado', p_actor, v_name, v_item.description);
  end if;

  delete from montaigne_fix.shopping_items where id = p_id and status = 'pendiente';

  return montaigne_fix.ticket_counts();
end;
$$;

create or replace function montaigne_fix.admin_edit_material(p_actor uuid, p_id uuid, p_description text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item montaigne_fix.shopping_items%rowtype;
  v_text text := btrim(coalesce(p_description, ''));
begin
  v_name := montaigne_fix.assert_manager(p_actor);

  select * into v_item
  from montaigne_fix.shopping_items
  where id = p_id
  for update;

  if not found or v_item.status <> 'pendiente' then
    raise exception 'MF: Este material ya se ha comprado o se ha borrado. Recarga la ficha.';
  end if;

  if char_length(v_text) < 1 or char_length(v_text) > 200 then
    raise exception 'MF: El artículo debe tener entre 1 y 200 caracteres.';
  end if;

  if v_text is distinct from v_item.description then
    update montaigne_fix.shopping_items
    set description = v_text
    where id = p_id and status = 'pendiente';

    if not found then
      raise exception 'MF: Este material ya se ha comprado o se ha borrado. Recarga la ficha.';
    end if;

    if v_item.ticket_id is not null then
      insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value, new_value)
      values (v_item.ticket_id, 'material_editado', p_actor, v_name, v_item.description, v_text);
    end if;
  end if;

  return montaigne_fix.ticket_counts();
end;
$$;

-- Cesta: partes (MF) y solicitudes del colegio (LZ). group = id del parte o de la solicitud.
create or replace function montaigne_fix.admin_shopping_list(p_actor uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform montaigne_fix.assert_manager(p_actor);

  return jsonb_build_object(
    'counts', montaigne_fix.ticket_counts(),
    'pending', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id,
        'description', i.description,
        'quantity', i.quantity,
        'kind', case when i.request_id is null then 'parte' else 'colegio' end,
        'requestedBy', coalesce(req.name, r.requester_name),
        'createdAt', i.created_at,
        'ticketId', coalesce(t.id, r.id),
        'code', coalesce(t.code, r.code),
        'repair', coalesce(t.description, ''),
        'location', coalesce(t.location, montaigne_fix.material_request_title(r.place, r.reason, r.requester_name))
      ) order by case when i.request_id is null then 0 else 1 end, coalesce(t.code, r.code), i.created_at), '[]'::jsonb)
      from montaigne_fix.shopping_items i
      left join montaigne_fix.tickets t on t.id = i.ticket_id
      left join montaigne_fix.material_requests r on r.id = i.request_id
      left join montaigne_fix.staff req on req.id = i.requested_by
      where i.status = 'pendiente'
    ),
    'recent', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id,
        'description', i.description,
        'quantity', i.quantity,
        'kind', case when i.request_id is null then 'parte' else 'colegio' end,
        'requestedBy', coalesce(req.name, r.requester_name),
        'purchasedBy', buy.name,
        'purchasedAt', i.purchased_at,
        'code', coalesce(t.code, r.code),
        'repair', coalesce(t.description, ''),
        'location', coalesce(t.location, montaigne_fix.material_request_title(r.place, r.reason, r.requester_name))
      ) order by i.purchased_at desc), '[]'::jsonb)
      from montaigne_fix.shopping_items i
      left join montaigne_fix.tickets t on t.id = i.ticket_id
      left join montaigne_fix.material_requests r on r.id = i.request_id
      left join montaigne_fix.staff req on req.id = i.requested_by
      left join montaigne_fix.staff buy on buy.id = i.purchased_by
      where i.status = 'comprado'
        and i.purchased_at >= now() - interval '30 days'
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Circulares
-- ---------------------------------------------------------------------------
create table montaigne_fix.circulars (
  id          uuid primary key default gen_random_uuid(),
  body        text not null check (char_length(btrim(body)) between 1 and 4000),
  place       text not null check (char_length(btrim(place)) between 1 and 200),
  event_at    timestamptz not null,
  file_path   text not null,
  file_name   text not null check (char_length(file_name) between 1 and 200),
  file_type   text not null,
  file_size   int not null check (file_size > 0),
  status      text not null default 'activa' check (status in ('activa', 'anulada')),
  version     int not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index circulars_created_idx on montaigne_fix.circulars (created_at desc);

-- ---------------------------------------------------------------------------
-- Autorizaciones de salida
-- ---------------------------------------------------------------------------
create table montaigne_fix.authorizations (
  id           uuid primary key default gen_random_uuid(),
  student_name text not null check (char_length(btrim(student_name)) between 3 and 160),
  exit_date    date not null,
  exit_time    time,
  course       text check (course is null or char_length(course) <= 60),
  class_group  text check (class_group is null or char_length(class_group) <= 60),
  file_path    text not null,
  file_name    text not null check (char_length(file_name) between 1 and 200),
  file_type    text not null,
  file_size    int not null check (file_size > 0),
  created_by   text not null,
  created_at   timestamptz not null default now(),
  updated_by   text,
  updated_at   timestamptz
);

create index authorizations_created_idx on montaigne_fix.authorizations (created_at desc);
create index authorizations_exit_idx on montaigne_fix.authorizations (exit_date);

comment on table montaigne_fix.authorizations is
  'Datos de menores. Solo por Edge Functions con código por correo. Se borran a los 12 meses de crearse.';

-- Búsqueda sin tildes ni mayúsculas.
create function montaigne_fix.fold(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(lower(coalesce(p_text, '')), 'áàäâéèëêíìïîóòöôúùüûñç', 'aaaaeeeeiiiioooouuuunc');
$$;

-- Listado: más recientes primero. Busca por nombre (sin tildes) y/o fecha de salida.
create function montaigne_fix.list_authorizations(p_query text, p_date date, p_limit int)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'studentName', a.student_name,
    'exitDate', a.exit_date,
    'exitTime', to_char(a.exit_time, 'HH24:MI'),
    'course', a.course,
    'group', a.class_group,
    'fileName', a.file_name,
    'fileType', a.file_type,
    'createdAt', a.created_at,
    'createdBy', a.created_by,
    'updatedAt', a.updated_at,
    'updatedBy', a.updated_by
  ) order by a.created_at desc), '[]'::jsonb)
  from (
    select *
    from montaigne_fix.authorizations x
    where x.created_at >= now() - interval '12 months'
      and (p_date is null or x.exit_date = p_date)
      and (
        coalesce(btrim(p_query), '') = ''
        or montaigne_fix.fold(x.student_name) like
          '%' || replace(replace(montaigne_fix.fold(btrim(p_query)), '%', ''), '_', '') || '%'
      )
    order by x.created_at desc
    limit greatest(1, least(coalesce(p_limit, 300), 500))
  ) a;
$$;

-- Códigos de un solo uso enviados por correo.
create table montaigne_fix.access_codes (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  scope       text not null check (scope in ('alta', 'consulta')),
  code_hash   text not null,
  attempts    int not null default 0,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

create index access_codes_email_idx on montaigne_fix.access_codes (email, created_at desc);

-- ---------------------------------------------------------------------------
-- Bucket privado para archivos de circulares y autorizaciones
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'montaigne-fix-colegio',
  'montaigne-fix-colegio',
  false,
  10485760, -- 10 MB
  array[
    'image/jpeg', 'image/png', 'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy "montaigne_fix_colegio_sin_acceso_cliente"
on storage.objects
as restrictive
for all
to anon, authenticated
using (bucket_id <> 'montaigne-fix-colegio')
with check (bucket_id <> 'montaigne-fix-colegio');

create policy "montaigne_fix_colegio_bucket_oculto"
on storage.buckets
as restrictive
for all
to anon, authenticated
using (id <> 'montaigne-fix-colegio')
with check (id <> 'montaigne-fix-colegio');

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------
alter table montaigne_fix.material_requests enable row level security;
alter table montaigne_fix.circulars enable row level security;
alter table montaigne_fix.authorizations enable row level security;
alter table montaigne_fix.access_codes enable row level security;

revoke all on montaigne_fix.material_requests, montaigne_fix.circulars, montaigne_fix.authorizations, montaigne_fix.access_codes
  from public, anon, authenticated;
grant all on montaigne_fix.material_requests, montaigne_fix.circulars, montaigne_fix.authorizations, montaigne_fix.access_codes
  to service_role;
revoke all on sequence montaigne_fix.material_request_code_seq from public, anon, authenticated;
grant usage, select on sequence montaigne_fix.material_request_code_seq to service_role;

revoke all on all functions in schema montaigne_fix from public, anon, authenticated;
grant execute on all functions in schema montaigne_fix to service_role;
