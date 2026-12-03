-- Alejandro: técnico con PIN propio (2711, hash en MF_TEAM_PIN_HASH_ALEJANDRO).
-- Solo ve y trabaja los partes asignados a él; no puede asignar ni quitarse partes.
-- Nadie del equipo ve ni toca los suyos. Gestión (Fran, Curro, Carlos) sí puede asignarle.
-- Recibe correo cuando Gestión le asigna un parte.

alter table montaigne_fix.staff
  add column if not exists own_only boolean not null default false,
  add column if not exists notify_on_assign boolean not null default false;

alter table montaigne_fix.staff drop constraint if exists staff_own_only_shape;
alter table montaigne_fix.staff add constraint staff_own_only_shape check (
  not own_only or (is_technician and not is_manager and not is_combo)
);

insert into montaigne_fix.staff (slug, name, full_name, email, is_manager, is_technician, own_only, notify_on_assign)
values ('alejandro', 'Alejandro', null, 'orleyalejandro@gmail.com', false, true, true, true)
on conflict (slug) do update
set name             = excluded.name,
    email            = excluded.email,
    is_manager       = excluded.is_manager,
    is_technician    = excluded.is_technician,
    own_only         = excluded.own_only,
    notify_on_assign = excluded.notify_on_assign,
    active           = true;

insert into montaigne_fix.session_versions (credential)
values ('pin-alejandro')
on conflict (credential) do nothing;

-- Correo nuevo: aviso de parte asignado.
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
  check (kind in ('nuevo', 'recibido', 'resuelto', 'cerrado', 'rechazado', 'duplicado', 'prueba', 'informe', 'aviso', 'asignado'));

-- ¿Puede este técnico ver un parte asignado a p_assigned?
-- PIN propio: solo los suyos. Resto: todo menos lo asignado a técnicos de PIN propio.
create or replace function montaigne_fix.staff_sees(p_actor uuid, p_assigned uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when coalesce((select own_only from montaigne_fix.staff where id = p_actor), false) then
      montaigne_fix.assignment_includes(p_assigned, p_actor)
    else
      p_assigned is null
      or not exists (select 1 from montaigne_fix.staff where id = p_assigned and own_only)
  end;
$$;

create or replace function montaigne_fix.assert_staff_sees(p_actor uuid, p_ticket uuid)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_assigned uuid;
begin
  select assigned_to into v_assigned from montaigne_fix.tickets where id = p_ticket;
  if not found or not montaigne_fix.staff_sees(p_actor, v_assigned) then
    raise exception 'MF: No encontramos esa incidencia.' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function montaigne_fix.technician_options()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object('id', id, 'slug', slug, 'name', name, 'combo', is_combo)
      order by
        array_position(
          array[
            'fran', 'agustin', 'andres', 'alejandro',
            'fran-agustin', 'fran-andres', 'agustin-andres', 'fran-agustin-andres'
          ],
          slug
        ),
        name
    ),
    '[]'::jsonb
  )
  from montaigne_fix.staff
  where active and is_technician;
$$;

-- Lo que el equipo puede elegir al pasar un parte: sin técnicos de PIN propio.
create or replace function montaigne_fix.team_assign_options()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
  from jsonb_array_elements(montaigne_fix.technician_options()) with ordinality as list(item, ord)
  where not exists (
    select 1 from montaigne_fix.staff s
    where s.id = (item ->> 'id')::uuid and s.own_only
  );
$$;

create or replace function montaigne_fix.admin_assign(p_actor uuid, p_ticket uuid, p_staff uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_old uuid;
begin
  perform montaigne_fix.assert_manager(p_actor);
  perform montaigne_fix.require_ticket(p_ticket);

  if p_staff is not null and not exists (
    select 1 from montaigne_fix.staff
    where id = p_staff and active and is_technician
  ) then
    raise exception 'MF: Solo se puede asignar a un técnico o a un equipo.';
  end if;

  select assigned_to into v_old from montaigne_fix.tickets where id = p_ticket for update;

  update montaigne_fix.tickets
  set assigned_to = p_staff
  where id = p_ticket;

  return montaigne_fix.ticket_counts()
    || jsonb_build_object('assignedChanged', p_staff is distinct from v_old);
end;
$$;

create or replace function montaigne_fix.staff_assign(p_actor uuid, p_ticket uuid, p_mode text, p_staff uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_status montaigne_fix.ticket_status;
  v_assigned uuid;
begin
  perform montaigne_fix.assert_technician(p_actor);

  if exists (select 1 from montaigne_fix.staff where id = p_actor and own_only) then
    raise exception 'MF: Solo gestión puede cambiar la asignación de tus partes.';
  end if;

  select status, assigned_to into v_status, v_assigned
  from montaigne_fix.tickets
  where id = p_ticket
  for update;

  if not found or not montaigne_fix.staff_sees(p_actor, v_assigned) then
    raise exception 'MF: No encontramos esa incidencia.' using errcode = 'P0002';
  end if;

  if p_mode = 'tomar' then
    if v_assigned = p_actor then
      return '{}'::jsonb;
    end if;
    if v_assigned is not null then
      raise exception 'MF: Esa incidencia ya tiene técnico.';
    end if;
    if v_status in ('cerrado', 'rechazado', 'duplicado') then
      raise exception 'MF: Esta incidencia ya está cerrada.';
    end if;
    update montaigne_fix.tickets set assigned_to = p_actor where id = p_ticket;
    return '{}'::jsonb;
  end if;

  if p_mode = 'soltar' then
    if not montaigne_fix.assignment_includes(v_assigned, p_actor) then
      raise exception 'MF: Solo puedes quitarte una tarea que sea tuya.';
    end if;
    update montaigne_fix.tickets set assigned_to = null where id = p_ticket;
    return '{}'::jsonb;
  end if;

  if p_mode = 'reasignar' then
    if v_status in ('cerrado', 'rechazado', 'duplicado') then
      raise exception 'MF: Esta incidencia ya está cerrada.';
    end if;
    if v_assigned is not null and not montaigne_fix.assignment_includes(v_assigned, p_actor) then
      raise exception 'MF: Solo puedes pasar una tarea que sea tuya.';
    end if;
    if p_staff is null then
      raise exception 'MF: Elige a un técnico o a un equipo.';
    end if;
    if p_staff = v_assigned then
      return '{}'::jsonb;
    end if;
    if not exists (
      select 1 from montaigne_fix.staff
      where id = p_staff and active and is_technician and not own_only
    ) then
      raise exception 'MF: Solo se puede asignar a Fran, Agustín, Andrés o un equipo.';
    end if;
    update montaigne_fix.tickets set assigned_to = p_staff where id = p_ticket;
    return '{}'::jsonb;
  end if;

  raise exception 'MF: Esa asignación no está permitida.';
end;
$$;

create or replace function montaigne_fix.staff_list_tickets(p_actor uuid, p_tab text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_tab text := coalesce(nullif(btrim(p_tab), ''), 'mias');
  v_tickets jsonb;
  v_own_only boolean;
begin
  perform montaigne_fix.assert_technician(p_actor);
  select own_only into v_own_only from montaigne_fix.staff where id = p_actor;

  if v_tab not in ('mias', 'sin_asignar', 'todas') then
    raise exception 'MF: Esa pestaña no existe.';
  end if;

  select coalesce(jsonb_agg(item order by sort_closed, sort_priority, created_at), '[]'::jsonb)
  into v_tickets
  from (
    select
      case when t.status = 'cerrado' then 1 else 0 end as sort_closed,
      case t.priority when 'p1' then 1 when 'p2' then 2 when 'p3' then 3 else 4 end as sort_priority,
      t.created_at,
      jsonb_build_object(
        'id', t.id,
        'code', t.code,
        'description', t.description,
        'notes', nullif(btrim(t.requester_notes), ''),
        'location', t.location,
        'status', t.status,
        'priority', t.priority,
        'assignee', s.name,
        'mine', montaigne_fix.assignment_includes(t.assigned_to, p_actor),
        'createdAt', t.created_at,
        'materials', coalesce((
          select jsonb_agg(
            jsonb_build_object('description', m.description, 'status', m.status)
            order by m.created_at
          )
          from montaigne_fix.shopping_items m
          where m.ticket_id = t.id
        ), '[]'::jsonb)
      ) as item
    from montaigne_fix.tickets t
    left join montaigne_fix.staff s on s.id = t.assigned_to
    where t.status <> 'duplicado'
      and montaigne_fix.staff_sees(p_actor, t.assigned_to)
      and (
        (
          v_tab = 'todas'
          and t.status not in ('resuelto', 'rechazado')
          and (
            t.status <> 'cerrado'
            or montaigne_fix.assignment_includes(t.assigned_to, p_actor)
          )
        )
        or (
          v_tab = 'mias'
          and montaigne_fix.assignment_includes(t.assigned_to, p_actor)
          and t.status <> 'cerrado'
        )
        or (
          v_tab = 'sin_asignar'
          and t.assigned_to is null
          and t.status not in ('cerrado', 'rechazado')
        )
      )
  ) listed;

  return jsonb_build_object(
    'tab', v_tab,
    'ownOnly', v_own_only,
    'tabs', jsonb_build_object(
      'mias', (
        select count(*) from montaigne_fix.tickets
        where montaigne_fix.assignment_includes(assigned_to, p_actor)
          and status not in ('duplicado', 'cerrado')
      ),
      'sinAsignar', (
        select count(*) from montaigne_fix.tickets
        where assigned_to is null and status not in ('cerrado', 'rechazado', 'duplicado')
          and montaigne_fix.staff_sees(p_actor, assigned_to)
      ),
      'todas', (
        select count(*) from montaigne_fix.tickets
        where status not in ('resuelto', 'rechazado', 'duplicado')
          and montaigne_fix.staff_sees(p_actor, assigned_to)
          and (
            status <> 'cerrado'
            or montaigne_fix.assignment_includes(assigned_to, p_actor)
          )
      )
    ),
    'technicians', montaigne_fix.team_assign_options(),
    'tickets', v_tickets
  );
end;
$$;

create or replace function montaigne_fix.staff_ticket_detail(p_actor uuid, p_code text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_ticket montaigne_fix.tickets%rowtype;
  v_duplicate text;
  v_assignee text;
  v_own_only boolean;
begin
  perform montaigne_fix.assert_technician(p_actor);
  select own_only into v_own_only from montaigne_fix.staff where id = p_actor;

  select * into v_ticket
  from montaigne_fix.tickets
  where code = upper(btrim(coalesce(p_code, '')));

  if not found or not montaigne_fix.staff_sees(p_actor, v_ticket.assigned_to) then
    raise exception 'MF: No encontramos esa incidencia.' using errcode = 'P0002';
  end if;

  select name into v_assignee from montaigne_fix.staff where id = v_ticket.assigned_to;
  select code into v_duplicate from montaigne_fix.tickets where id = v_ticket.duplicate_of;

  return jsonb_build_object(
    'actorId', p_actor,
    'ownOnly', v_own_only,
    'technicians', case when v_own_only then '[]'::jsonb else montaigne_fix.team_assign_options() end,
    'ticket', jsonb_build_object(
      'id', v_ticket.id,
      'code', v_ticket.code,
      'requesterName', v_ticket.requester_name,
      'requesterEmail', v_ticket.requester_email,
      'description', v_ticket.description,
      'location', v_ticket.location,
      'requesterNotes', v_ticket.requester_notes,
      'status', v_ticket.status,
      'priority', v_ticket.priority,
      'assignee', v_assignee,
      'assigneeId', v_ticket.assigned_to,
      'mine', montaigne_fix.assignment_includes(v_ticket.assigned_to, p_actor),
      'duplicateOf', v_duplicate,
      'rejectionReason', v_ticket.rejection_reason,
      'createdAt', v_ticket.created_at,
      'assignedAt', v_ticket.assigned_at,
      'resolvedAt', v_ticket.resolved_at,
      'closedAt', v_ticket.closed_at
    ),
    'linkedDuplicates', montaigne_fix.linked_duplicates_json(v_ticket.id),
    'photos', montaigne_fix.ticket_photos_json(v_ticket.id),
    'notes', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', n.id, 'kind', n.kind, 'body', n.body, 'author', a.name, 'createdAt', n.created_at
      ) order by n.created_at, n.id), '[]'::jsonb)
      from montaigne_fix.ticket_notes n
      join montaigne_fix.staff a on a.id = n.author_id
      where n.ticket_id = v_ticket.id
    ),
    'events', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id, 'type', e.event_type, 'actor', e.actor_label,
        'old', e.old_value, 'new', e.new_value, 'createdAt', e.created_at
      ) order by e.created_at, e.id), '[]'::jsonb)
      from montaigne_fix.ticket_events e
      where e.ticket_id = v_ticket.id
    ),
    'materials', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', i.id,
        'description', i.description,
        'status', i.status,
        'requestedBy', req.name,
        'requestedById', i.requested_by,
        'createdAt', i.created_at,
        'purchasedBy', buy.name,
        'purchasedAt', i.purchased_at
      ) order by case when i.status = 'pendiente' then 0 else 1 end, i.created_at), '[]'::jsonb)
      from montaigne_fix.shopping_items i
      join montaigne_fix.staff req on req.id = i.requested_by
      left join montaigne_fix.staff buy on buy.id = i.purchased_by
      where i.ticket_id = v_ticket.id
    )
  );
end;
$$;

create or replace function montaigne_fix.staff_add_materials(p_actor uuid, p_ticket uuid, p_lines text[])
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_line text;
  v_added int := 0;
  v_status montaigne_fix.ticket_status;
begin
  v_name := montaigne_fix.assert_technician(p_actor);
  perform montaigne_fix.require_ticket(p_ticket);
  perform montaigne_fix.assert_staff_sees(p_actor, p_ticket);

  select status into v_status from montaigne_fix.tickets where id = p_ticket;
  if v_status in ('cerrado', 'rechazado', 'duplicado') then
    raise exception 'MF: En un parte cerrado, rechazado o duplicado no se pueden cambiar los materiales.';
  end if;

  if p_lines is null or cardinality(p_lines) = 0 then
    raise exception 'MF: Escribe al menos un artículo, uno por línea.';
  end if;
  if cardinality(p_lines) > 40 then
    raise exception 'MF: Puedes enviar hasta 40 artículos a la vez.';
  end if;

  foreach v_line in array p_lines loop
    v_line := btrim(coalesce(v_line, ''));
    if v_line = '' then
      continue;
    end if;
    if char_length(v_line) > 200 then
      raise exception 'MF: Cada artículo puede tener como máximo 200 caracteres.';
    end if;

    insert into montaigne_fix.shopping_items (ticket_id, description, requested_by)
    values (p_ticket, v_line, p_actor);

    insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, new_value)
    values (p_ticket, 'material_solicitado', p_actor, v_name, v_line);

    v_added := v_added + 1;
  end loop;

  if v_added = 0 then
    raise exception 'MF: Escribe al menos un artículo, uno por línea.';
  end if;

  return '{}'::jsonb;
end;
$$;

create or replace function montaigne_fix.staff_edit_material(p_actor uuid, p_id uuid, p_description text)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item montaigne_fix.shopping_items%rowtype;
  v_text text := btrim(coalesce(p_description, ''));
  v_status montaigne_fix.ticket_status;
begin
  v_name := montaigne_fix.assert_technician(p_actor);

  select * into v_item
  from montaigne_fix.shopping_items
  where id = p_id
  for update;

  if not found or v_item.status <> 'pendiente' then
    raise exception 'MF: Este material ya se ha comprado o se ha borrado. Recarga la ficha.';
  end if;
  perform montaigne_fix.assert_staff_sees(p_actor, v_item.ticket_id);

  select status into v_status from montaigne_fix.tickets where id = v_item.ticket_id;
  if v_status in ('cerrado', 'rechazado', 'duplicado') then
    raise exception 'MF: En un parte cerrado, rechazado o duplicado no se pueden cambiar los materiales.';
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

    insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value, new_value)
    values (v_item.ticket_id, 'material_editado', p_actor, v_name, v_item.description, v_text);
  end if;

  return '{}'::jsonb;
end;
$$;

create or replace function montaigne_fix.staff_delete_material(p_actor uuid, p_id uuid)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_item montaigne_fix.shopping_items%rowtype;
  v_status montaigne_fix.ticket_status;
begin
  v_name := montaigne_fix.assert_technician(p_actor);

  select * into v_item
  from montaigne_fix.shopping_items
  where id = p_id
  for update;

  if not found or v_item.status <> 'pendiente' then
    raise exception 'MF: Este material ya se ha comprado o se ha borrado. Recarga la ficha.';
  end if;
  perform montaigne_fix.assert_staff_sees(p_actor, v_item.ticket_id);

  select status into v_status from montaigne_fix.tickets where id = v_item.ticket_id;
  if v_status in ('cerrado', 'rechazado', 'duplicado') then
    raise exception 'MF: En un parte cerrado, rechazado o duplicado no se pueden cambiar los materiales.';
  end if;

  delete from montaigne_fix.shopping_items where id = p_id and status = 'pendiente';

  if not found then
    raise exception 'MF: Este material ya se ha comprado o se ha borrado. Recarga la ficha.';
  end if;

  insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value)
  values (v_item.ticket_id, 'material_borrado', p_actor, v_name, v_item.description);

  return '{}'::jsonb;
end;
$$;

-- Fotos: desde el panel del equipo, solo en partes que ese técnico puede ver.
create or replace function montaigne_fix.assert_photo_actor(p_actor uuid, p_as_manager boolean)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  if p_as_manager then
    return montaigne_fix.assert_manager(p_actor);
  end if;
  return montaigne_fix.assert_technician(p_actor);
end;
$$;

create or replace function montaigne_fix.add_ticket_photos(
  p_actor uuid,
  p_ticket uuid,
  p_paths text[],
  p_as_manager boolean
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_path text;
  v_order int;
  v_added int := 0;
begin
  v_name := montaigne_fix.assert_photo_actor(p_actor, p_as_manager);
  perform montaigne_fix.require_ticket(p_ticket);
  if not p_as_manager then
    perform montaigne_fix.assert_staff_sees(p_actor, p_ticket);
  end if;
  perform 1 from montaigne_fix.tickets where id = p_ticket for update;

  if p_paths is null or cardinality(p_paths) = 0 then
    raise exception 'MF: Añade al menos una foto.';
  end if;

  select count(*), coalesce(max(sort_order), 0)
    into v_added, v_order
  from montaigne_fix.ticket_photos
  where ticket_id = p_ticket;
  if v_added + cardinality(p_paths) > 10 then
    raise exception 'MF: Este parte ya tiene 10 fotos.';
  end if;
  v_added := 0;

  foreach v_path in array p_paths loop
    v_path := btrim(coalesce(v_path, ''));
    if v_path = '' then
      continue;
    end if;
    if not montaigne_fix.photo_path_allowed(p_ticket, v_path) then
      raise exception 'MF: Esa foto no pertenece a este parte.';
    end if;
    v_order := v_order + 1;
    insert into montaigne_fix.ticket_photos (ticket_id, path, sort_order, uploaded_by)
    values (p_ticket, v_path, v_order, p_actor);
    insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, new_value)
    values (p_ticket, 'foto_anadida', p_actor, v_name, v_path);
    v_added := v_added + 1;
  end loop;

  if v_added = 0 then
    raise exception 'MF: Añade al menos una foto.';
  end if;
  return jsonb_build_object('added', v_added);
end;
$$;

create or replace function montaigne_fix.delete_ticket_photo(
  p_actor uuid,
  p_photo uuid,
  p_as_manager boolean
)
returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_name text;
  v_row montaigne_fix.ticket_photos%rowtype;
begin
  v_name := montaigne_fix.assert_photo_actor(p_actor, p_as_manager);

  select * into v_row from montaigne_fix.ticket_photos where id = p_photo for update;
  if not found then
    raise exception 'MF: No encontramos esa foto.' using errcode = 'P0002';
  end if;
  if not p_as_manager then
    perform montaigne_fix.assert_staff_sees(p_actor, v_row.ticket_id);
  end if;

  if not p_as_manager and v_row.uploaded_by is distinct from p_actor then
    raise exception 'MF: Solo puedes borrar las fotos que has subido tú. Las del solicitante las borra gestión.';
  end if;

  delete from montaigne_fix.ticket_photos where id = p_photo;
  insert into montaigne_fix.ticket_events (ticket_id, event_type, actor_id, actor_label, old_value)
  values (v_row.ticket_id, 'foto_borrada', p_actor, v_name, v_row.path);

  return jsonb_build_object('photoPath', v_row.path, 'ticketId', v_row.ticket_id);
end;
$$;

revoke all on function montaigne_fix.staff_sees(uuid, uuid) from public, anon, authenticated;
revoke all on function montaigne_fix.assert_staff_sees(uuid, uuid) from public, anon, authenticated;
revoke all on function montaigne_fix.team_assign_options() from public, anon, authenticated;
revoke all on function montaigne_fix.technician_options() from public, anon, authenticated;
revoke all on function montaigne_fix.admin_assign(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_assign(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_list_tickets(uuid, text) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_ticket_detail(uuid, text) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_add_materials(uuid, uuid, text[]) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_edit_material(uuid, uuid, text) from public, anon, authenticated;
revoke all on function montaigne_fix.staff_delete_material(uuid, uuid) from public, anon, authenticated;
revoke all on function montaigne_fix.assert_photo_actor(uuid, boolean) from public, anon, authenticated;
revoke all on function montaigne_fix.add_ticket_photos(uuid, uuid, text[], boolean) from public, anon, authenticated;
revoke all on function montaigne_fix.delete_ticket_photo(uuid, uuid, boolean) from public, anon, authenticated;

grant execute on function montaigne_fix.staff_sees(uuid, uuid) to service_role;
grant execute on function montaigne_fix.assert_staff_sees(uuid, uuid) to service_role;
grant execute on function montaigne_fix.team_assign_options() to service_role;
grant execute on function montaigne_fix.technician_options() to service_role;
grant execute on function montaigne_fix.admin_assign(uuid, uuid, uuid) to service_role;
grant execute on function montaigne_fix.staff_assign(uuid, uuid, text, uuid) to service_role;
grant execute on function montaigne_fix.staff_list_tickets(uuid, text) to service_role;
grant execute on function montaigne_fix.staff_ticket_detail(uuid, text) to service_role;
grant execute on function montaigne_fix.staff_add_materials(uuid, uuid, text[]) to service_role;
grant execute on function montaigne_fix.staff_edit_material(uuid, uuid, text) to service_role;
grant execute on function montaigne_fix.staff_delete_material(uuid, uuid) to service_role;
grant execute on function montaigne_fix.assert_photo_actor(uuid, boolean) to service_role;
grant execute on function montaigne_fix.add_ticket_photos(uuid, uuid, text[], boolean) to service_role;
grant execute on function montaigne_fix.delete_ticket_photo(uuid, uuid, boolean) to service_role;
