-- 0119 — "NÃO RODA MAIS": o caminhão bateu / parou e saiu de operação (pedido de 12/11, aplicada 22/12)
--
-- Pedido do Emerson: "quando a pessoa liga, às vezes o carro já bateu e não está
-- mais em operação. Quero a opção 'Não roda mais' e, nesse caso, esse carro é
-- retirado dos caminhões a serem trabalhados."
--
-- O que este caso NÃO é:
--   • não é "fora de área" — lá o caminhão roda e afere, só que em outra praça;
--   • não é "não é mais o dono" — lá o caminhão continua sendo alvo, quem está
--     errado é o contato, e ele volta sozinho quando a base trouxer outro dono;
--   • não é "recusou" — recusa é do dono, e passa; aqui o caminhão acabou.
--
-- Efeito: sai da fila (todos os baldes), dos meses de vencimento e do envio de
-- WhatsApp; continua achável pela busca por placa (balcão) e visível para a
-- gestão no filtro "Não roda mais", com data e autor. Desfazer é
-- `desmarcar_nao_roda_mais` (com motivo, em `correcoes`), como as outras marcas.
--
-- Caminho de volta automático: se aparecer uma aferição com data igual ou
-- posterior à marca (Aferido no balcão, "aferiu no concorrente", importação),
-- o caminhão roda — a marca cai sozinha e fica registrado em `correcoes`.
--
-- (Era a 0118 de 13/11; o número foi tomado pela "reaferição + retroativo" de 22/12.)

alter table public.caminhoneiros
  add column if not exists nao_roda_em timestamptz,
  add column if not exists nao_roda_por uuid references public.equipe(user_id) on delete set null;

comment on column public.caminhoneiros.nao_roda_em is
  'Quando alguem informou que o caminhao nao roda mais (bateu, parou). Sai da fila, dos vencimentos e do WhatsApp; cai sozinho se aparecer afericao com data igual ou posterior.';

create index if not exists caminhoneiros_nao_roda_idx
  on public.caminhoneiros (unidade_id) where (nao_roda_em is not null);

-- o desfecho novo. (Este trecho foi executado pelo Raphael no SQL Editor em 22/12:
-- o conector não mostra a confirmação que o "drop constraint" pede. O resto da
-- migration foi aplicado pelo conector em seguida.)
alter table public.ligacoes drop constraint if exists ligacoes_resultado_check;
alter table public.ligacoes add constraint ligacoes_resultado_check
  check (resultado = any (array[
    'atendeu','nao_atendeu','numero_invalido','recusou','agendou','reagendar',
    'whatsapp_enviado','aferido','autorizou_whatsapp','atualizacao',
    'aferiu_fora','fora_de_area','dono_trocou','nao_roda_mais' ]));

-- ------------------------------------------------------- registrar_contato
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'registrar_contato';
  if v_def is null then raise exception 'registrar_contato nao encontrada'; end if;

  v_velho := $a$    when 'dono_trocou'        then 'novo'   -- idem: o cadastro é que está velho$a$;
  v_novo  := $a$    when 'dono_trocou'        then 'novo'   -- idem: o cadastro é que está velho
    when 'nao_roda_mais'      then 'novo'   -- 0119: sai pela marca; o caminhão acabou$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a tabela de status nao foi encontrada'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  v_velho := $a$  elsif p_resultado = 'dono_trocou' then
    update public.caminhoneiros
       set dono_trocou_em = now(), dono_trocou_por = auth.uid()
     where id = p_lead;
    v_notas := coalesce(v_notas,
      'Informou que nao e mais o dono. Aguardando a troca de proprietario no cadastro.');
  end if;$a$;
  v_novo := $a$  elsif p_resultado = 'dono_trocou' then
    update public.caminhoneiros
       set dono_trocou_em = now(), dono_trocou_por = auth.uid()
     where id = p_lead;
    v_notas := coalesce(v_notas,
      'Informou que nao e mais o dono. Aguardando a troca de proprietario no cadastro.');

  elsif p_resultado = 'nao_roda_mais' then
    update public.caminhoneiros
       set nao_roda_em = now(), nao_roda_por = auth.uid()
     where id = p_lead;
    v_notas := coalesce(v_notas, 'Informou que o caminhao nao roda mais (bateu / saiu de operacao).');
  end if;$a$;
  if position(v_velho in v_def) = 0 then raise exception 'o bloco de efeitos nao foi encontrado'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  execute v_def;
end $$;

-- ------------------------------------------------------------- fila_leads
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'fila_leads';
  if v_def is null then raise exception 'fila_leads nao encontrada'; end if;

  v_velho := $a$                 when p_filtro in ('sem_telefone','fora_de_area','dono_trocou') then c.tem_tacografo = true$a$;
  v_novo  := $a$                 when p_filtro in ('sem_telefone','fora_de_area','dono_trocou','nao_roda_mais') then c.tem_tacografo = true$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a lista de filtros nao foi encontrada'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  -- baldes disjuntos; "não roda mais" tem precedência sobre todos os outros
  v_velho := $a$            or (case
                  when p_filtro = 'dono_trocou' then c.dono_trocou_em is not null
                  when p_filtro = 'fora_de_area' then c.dono_trocou_em is null
                       and c.fora_de_area_em is not null
                  when p_filtro = 'sem_telefone' then c.dono_trocou_em is null
                       and c.fora_de_area_em is null
                       and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                                    coalesce(e.fone_cls,0)) = 0
                  else c.dono_trocou_em is null and c.fora_de_area_em is null
                       and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                                    coalesce(e.fone_cls,0)) > 0
                end))$a$;
  v_novo := $a$            or (case
                  when p_filtro = 'nao_roda_mais' then c.nao_roda_em is not null
                  when p_filtro = 'dono_trocou' then c.nao_roda_em is null
                       and c.dono_trocou_em is not null
                  when p_filtro = 'fora_de_area' then c.nao_roda_em is null
                       and c.dono_trocou_em is null
                       and c.fora_de_area_em is not null
                  when p_filtro = 'sem_telefone' then c.nao_roda_em is null
                       and c.dono_trocou_em is null
                       and c.fora_de_area_em is null
                       and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                                    coalesce(e.fone_cls,0)) = 0
                  else c.nao_roda_em is null
                       and c.dono_trocou_em is null and c.fora_de_area_em is null
                       and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                                    coalesce(e.fone_cls,0)) > 0
                end))$a$;
  if position(v_velho in v_def) = 0 then raise exception 'os baldes da fila nao foram encontrados'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  execute v_def;
end $$;

-- ----------------------------------------------------------- contar_leads
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'contar_leads';
  if v_def is null then raise exception 'contar_leads nao encontrada'; end if;

  v_velho := $a$           c.dono_trocou_em is not null as trocou,$a$;
  v_novo  := $a$           c.nao_roda_em is not null as parou,
           c.dono_trocou_em is not null as trocou,$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a coluna trocou nao foi encontrada'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  v_velho := $a$           c.dono_trocou_em is null and c.fora_de_area_em is null
             and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                          coalesce(e.fone_cls, 0)) > 0 as trabalhavel$a$;
  v_novo  := $a$           c.nao_roda_em is null and c.dono_trocou_em is null and c.fora_de_area_em is null
             and greatest(case when c.telefone_invalido_em is null then c.fone_cls else 0 end,
                          coalesce(e.fone_cls, 0)) > 0 as trabalhavel$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a coluna trabalhavel nao foi encontrada'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  v_velho := $a$    'sem_telefone',     count(*) filter (where not trocou and not fora and not tem_fone),
    'fora_de_area',     count(*) filter (where not trocou and fora),
    'dono_trocou',      count(*) filter (where trocou)$a$;
  v_novo  := $a$    'sem_telefone',     count(*) filter (where not parou and not trocou and not fora and not tem_fone),
    'fora_de_area',     count(*) filter (where not parou and not trocou and fora),
    'dono_trocou',      count(*) filter (where not parou and trocou),
    'nao_roda_mais',    count(*) filter (where parou)$a$;
  if position(v_velho in v_def) = 0 then raise exception 'os contadores dos baldes nao foram encontrados'; end if;
  v_def := replace(v_def, v_velho, v_novo);

  execute v_def;
end $$;

-- --------------------------------------------------- meses_de_vencimento
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'meses_de_vencimento';
  if v_def is null then raise exception 'meses_de_vencimento nao encontrada'; end if;

  v_velho := $a$      and c.dono_trocou_em is null$a$;
  v_novo  := $a$      and c.dono_trocou_em is null
      and c.nao_roda_em is null$a$;
  if position(v_velho in v_def) = 0 then raise exception 'o filtro de dono trocou nao foi encontrado'; end if;
  execute replace(v_def, v_velho, v_novo);
end $$;

-- ------------------------------------------------ registrar_envio_whatsapp
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'registrar_envio_whatsapp';
  if v_def is null then raise exception 'registrar_envio_whatsapp nao encontrada'; end if;

  v_velho := $a$  -- 0101b — quem disse que nao e mais o dono nao recebe mensagem, nem pela busca$a$;
  v_novo  := $a$  -- 0119 — caminhão que não roda mais não recebe mensagem, nem pela busca
  if exists (select 1 from public.caminhoneiros c
              where c.id = p_lead and c.nao_roda_em is not null) then
    raise exception 'este caminhao foi marcado como "nao roda mais" — desfaca a marca na ficha se ele voltou a rodar';
  end if;
  -- 0101b — quem disse que nao e mais o dono nao recebe mensagem, nem pela busca$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a trava do dono trocou nao foi encontrada'; end if;
  execute replace(v_def, v_velho, v_novo);
end $$;

-- ---------------------------------------------------- conferencia_contagens
do $$
declare v_def text; v_velho text; v_novo text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'conferencia_contagens';
  if v_def is null then raise exception 'conferencia_contagens nao encontrada'; end if;

  v_velho := $a$    checagem := 'fila + sem telefone + fora de area + dono trocou = regua na fila';
    a := (public.contar_leads(u.id)->>'total')::bigint
       + (public.contar_leads(u.id)->>'sem_telefone')::bigint
       + (public.contar_leads(u.id)->>'fora_de_area')::bigint
       + (public.contar_leads(u.id)->>'dono_trocou')::bigint;$a$;
  v_novo  := $a$    checagem := 'contar_leads.nao_roda_mais = lista Nao roda mais';
    a := (public.contar_leads(u.id)->>'nao_roda_mais')::bigint;
    b := (public.fila_leads(1, 1, 'nao_roda_mais', null, u.id, null)->>'total')::bigint;
    ok := a = b; return next;

    checagem := 'fila + sem telefone + fora de area + dono trocou + nao roda mais = regua na fila';
    a := (public.contar_leads(u.id)->>'total')::bigint
       + (public.contar_leads(u.id)->>'sem_telefone')::bigint
       + (public.contar_leads(u.id)->>'fora_de_area')::bigint
       + (public.contar_leads(u.id)->>'dono_trocou')::bigint
       + (public.contar_leads(u.id)->>'nao_roda_mais')::bigint;$a$;
  if position(v_velho in v_def) = 0 then raise exception 'a soma dos baldes nao foi encontrada'; end if;
  execute replace(v_def, v_velho, v_novo);
end $$;

-- ------------------------------------------------ o caminho de volta, à mão
create or replace function public.desmarcar_nao_roda_mais(p_lead uuid, p_motivo text default null)
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_unidade uuid;
begin
  if not public.is_equipe_ativa() then raise exception 'acesso negado'; end if;
  select c.unidade_id into v_unidade from public.caminhoneiros c where c.id = p_lead;
  if v_unidade is null then raise exception 'lead nao encontrado'; end if;
  if not (public.is_admin() or v_unidade = public.unidade_do_usuario()) then
    raise exception 'acesso negado';
  end if;

  update public.caminhoneiros
     set nao_roda_em = null, nao_roda_por = null, updated_at = now()
   where id = p_lead;

  insert into public.correcoes (quem, unidade_id, acao, alvo_tipo, alvo_id, motivo)
  values (auth.uid(), v_unidade, 'desmarcar_nao_roda_mais', 'lead', p_lead,
          nullif(btrim(coalesce(p_motivo,'')),''));

  return (select to_jsonb(c) - 'documento' from public.caminhoneiros c where c.id = p_lead);
end $function$;

revoke all on function public.desmarcar_nao_roda_mais(uuid, text) from public, anon;
grant execute on function public.desmarcar_nao_roda_mais(uuid, text) to authenticated, service_role;

-- ------------------------------------------- o caminho de volta, sozinho
-- Se chegar uma aferição com data igual ou posterior ao dia da marca, o caminhão
-- roda: a marca cai, por qualquer caminho que mude a data (Aferido, concorrente,
-- importação, correção à mão). Fica em `correcoes` para a gestão saber.
create or replace function public.trg_nao_roda_cai_com_afericao()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
begin
  if old.nao_roda_em is not null
     and new.nao_roda_em is not null
     and new.data_ultima_afericao is not null
     and new.data_ultima_afericao is distinct from old.data_ultima_afericao
     and new.data_ultima_afericao >= (old.nao_roda_em at time zone 'America/Sao_Paulo')::date then
    new.nao_roda_em := null;
    new.nao_roda_por := null;
    insert into public.correcoes (quem, unidade_id, acao, alvo_tipo, alvo_id, motivo)
    values (auth.uid(), new.unidade_id, 'nao_roda_mais_caiu', 'lead', new.id,
            'Apareceu afericao em ' || to_char(new.data_ultima_afericao,'DD/MM/YYYY')
            || ', depois da marca "nao roda mais": o caminhao voltou para a fila.');
  end if;
  return new;
end $function$;

create or replace trigger trg_nao_roda_cai_com_afericao
  before update of data_ultima_afericao on public.caminhoneiros
  for each row execute function public.trg_nao_roda_cai_com_afericao();
