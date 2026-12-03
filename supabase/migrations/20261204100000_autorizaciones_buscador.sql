-- Autorizaciones: un solo listado con buscador por nombre, curso o clase,
-- y comparación de nombres sin tildes, mayúsculas ni espacios de más.
-- Una autorización nueva con el mismo alumno sustituye a la anterior (la Edge Function avisa antes).

create or replace function montaigne_fix.fold(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(
    lower(coalesce(p_text, '')),
    'áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ',
    'aaaaaeeeeiiiiooooouuuuncaaaaaeeeeiiiiooooouuuunc'
  );
$$;

-- Clave para comparar nombres: sin tildes, en minúsculas, guiones como espacios y un solo espacio entre palabras.
create or replace function montaigne_fix.name_key(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(montaigne_fix.fold(p_text), '[\s\-]+', ' ', 'g'));
$$;

-- p_date se mantiene por compatibilidad; ya no se usa.
create or replace function montaigne_fix.list_authorizations(p_query text, p_date date, p_limit int)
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
      and (
        montaigne_fix.name_key(p_query) = ''
        or montaigne_fix.name_key(concat_ws(' ', x.student_name, x.course, x.class_group))
          like '%' || replace(replace(montaigne_fix.name_key(p_query), '%', ''), '_', '') || '%'
      )
    order by x.created_at desc
    limit greatest(1, least(coalesce(p_limit, 300), 500))
  ) a;
$$;

-- Autorizaciones del mismo alumno (salvo p_exclude), para avisar antes de sustituirlas.
create or replace function montaigne_fix.same_student_authorizations(p_name text, p_exclude uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'studentName', a.student_name,
    'exitDate', a.exit_date,
    'createdAt', a.created_at,
    'filePath', a.file_path
  ) order by a.created_at desc), '[]'::jsonb)
  from montaigne_fix.authorizations a
  where montaigne_fix.name_key(a.student_name) = montaigne_fix.name_key(p_name)
    and (p_exclude is null or a.id <> p_exclude);
$$;

revoke all on function montaigne_fix.fold(text) from public, anon, authenticated;
revoke all on function montaigne_fix.name_key(text) from public, anon, authenticated;
revoke all on function montaigne_fix.list_authorizations(text, date, int) from public, anon, authenticated;
revoke all on function montaigne_fix.same_student_authorizations(text, uuid) from public, anon, authenticated;
grant execute on function montaigne_fix.fold(text) to service_role;
grant execute on function montaigne_fix.name_key(text) to service_role;
grant execute on function montaigne_fix.list_authorizations(text, date, int) to service_role;
grant execute on function montaigne_fix.same_student_authorizations(text, uuid) to service_role;
