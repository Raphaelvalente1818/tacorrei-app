-- 0118 — Reaferição em menos de N dias e data retroativa só com o gestor (22/12/2026)
--
-- Decisão do Emerson (22/12), depois da auditoria anti-fraude de 18/12:
--   1. A trava de duplicidade da 0113h (mesma aferição a até 30 dias) continua para todos.
--      Entre 31 e `reafericao_dias` (180) só o gestor da unidade ou o admin geral registra
--      (tacógrafo trocado/reaferido de verdade). A operadora vê a aferição anterior e é
--      orientada a "Desfazer aferição" ou chamar o gestor.
--   2. Aferição com data mais antiga que `retroativo_dias` (3 dias corridos) só o gestor
--      ou o admin registra; o ponto fica com origem = 'retroativo' (o valor do check já
--      existia e nunca era gravado). Mês fechado continua 'atrasado'.
-- Nada muda na pontuação (classe, valor, atribuição, balcão). Só banco; o front só
-- precisa mostrar a mensagem de recusa, como já faz com a 0113h.

alter table public.parametros_pontos
  add column if not exists reafericao_dias integer not null default 180,
  add column if not exists retroativo_dias integer not null default 3;

comment on column public.parametros_pontos.reafericao_dias is
  'Nova aferição do mesmo caminhão a menos de N dias da anterior só entra pelo gestor (até 30 dias ninguém).';
comment on column public.parametros_pontos.retroativo_dias is
  'Aferição com data mais antiga que N dias corridos só entra pelo gestor; o ponto fica com origem retroativo.';

-- ---------------------------------------------------------------------------
-- pontuar_afericao: única mudança é a origem ('retroativo' quando a data passa do limite)
-- ---------------------------------------------------------------------------
create or replace function public.pontuar_afericao(p_lead uuid, p_data date, p_ligacao uuid, p_posto_ant text, p_data_ant date)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  prm record; v_emp uuid; v_unidade uuid; v_situacao text; v_nossos_antes integer := 0;
  v_venc date; v_nosso boolean; v_classe text; v_pontos integer; v_bonus integer := 0;
  v_conq boolean := false; v_op uuid; v_contato uuid; v_contato_em timestamptz;
  v_ini timestamptz; v_fim timestamptz; v_balcao boolean := false;
  v_hoje date; v_fechada boolean; v_origem text;
begin
  select * into prm from public.parametros_pontos where id = 1;
  select c.empresa_id, c.unidade_id into v_emp, v_unidade from public.caminhoneiros c where c.id = p_lead;
  if v_unidade is null then return; end if;

  if v_emp is not null then
    select e.situacao into v_situacao from public.empresas e where e.id = v_emp;
    select count(*) into v_nossos_antes
      from public.caminhoneiros x
     where x.empresa_id = v_emp and x.id <> p_lead and public.posto_do_grupo(x.posto_afericao, x.unidade_id);
  end if;

  v_venc  := (p_data_ant + interval '2 years')::date;
  v_nosso := public.posto_do_grupo(p_posto_ant, v_unidade);
  v_classe := case
    when v_situacao = 'contrato' then 'contrato'
    when v_venc is not null and v_venc < p_data - prm.carencia_vencido_dias then 'vencido'
    when v_nosso then 'renovacao'
    when v_emp is null then 'conquista_avulso'
    when v_nossos_antes > 0 then 'conquista_mista'
    else 'conquista_virgem' end;
  v_pontos := case v_classe
    when 'contrato' then prm.contrato
    when 'vencido' then prm.vencido
    when 'renovacao' then prm.renovacao
    when 'conquista_avulso' then prm.conquista_avulso
    when 'conquista_mista' then prm.conquista_mista
    else prm.conquista_virgem end;

  if v_emp is not null and coalesce(v_situacao, '') <> 'contrato' and v_nossos_antes = 0 and not v_nosso
     and not exists (select 1 from public.pontos p where p.empresa_id = v_emp and p.empresa_conquistada) then
    v_conq := true; v_bonus := prm.bonus_empresa;
  end if;

  v_ini := ((p_data - prm.janela_atribuicao_dias)::timestamp) at time zone 'America/Sao_Paulo';
  v_fim := ((p_data + 1)::timestamp) at time zone 'America/Sao_Paulo';
  select l.operador_id, l.id, l.created_at into v_op, v_contato, v_contato_em
    from public.ligacoes l
   where (l.caminhoneiro_id = p_lead or (v_emp is not null and l.empresa_id = v_emp))
     and l.canal in ('ligacao_ativa', 'ligacao_passiva', 'whatsapp')
     and l.resultado not in ('aferido', 'atualizacao')
     and l.operador_id is not null
     and l.created_at >= v_ini and l.created_at < v_fim
     and (p_data < prm.antecedencia_desde
          or (l.created_at at time zone 'America/Sao_Paulo')::date <= p_data - coalesce(prm.antecedencia_dias, 0))
   order by l.created_at desc limit 1;

  if v_op is null and auth.uid() is not null
     and not exists (select 1 from public.equipe a where a.user_id = auth.uid() and a.papel = 'admin')
     and cardinality(public.faltas_cadastro(p_lead, false)) = 0
     and exists (select 1 from public.caminhoneiros cc where cc.id = p_lead and cc.fone_cls = 11) then
    v_balcao := true; v_op := auth.uid(); v_contato := null; v_contato_em := null;
    v_pontos := coalesce(prm.balcao, 1); v_bonus := 0;
  end if;

  v_hoje    := (now() at time zone 'America/Sao_Paulo')::date;
  v_fechada := public.competencia_fechada(v_unidade, p_data);
  v_origem  := case when v_fechada then 'atrasado'
                    when p_data < v_hoje - coalesce(prm.retroativo_dias, 3) then 'retroativo'
                    else 'app' end;

  insert into public.pontos
    (ligacao_id, caminhoneiro_id, empresa_id, unidade_id, data_afericao, competencia, classe,
     posto_anterior, venc_anterior, empresa_conquistada, pontos, bonus, operadora_id, contato_id,
     contato_em, registrado_por, origem, balcao)
  values
    (p_ligacao, p_lead, v_emp, v_unidade, p_data,
     case when v_fechada then date_trunc('month', current_date)::date else date_trunc('month', p_data)::date end,
     v_classe, p_posto_ant, v_venc, v_conq, v_pontos, v_bonus, v_op, v_contato, v_contato_em,
     auth.uid(), v_origem, v_balcao)
  on conflict (ligacao_id) do nothing;
end $function$;

-- ---------------------------------------------------------------------------
-- registrar_afericao: trava de retroativo + janela de reaferição com passe do gestor
-- ---------------------------------------------------------------------------
create or replace function public.registrar_afericao(p_lead uuid, p_data date, p_notas text default null, p_marcar_aferido boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_unidade uuid; v_posto_unidade text; v_posto_ant text; v_data_ant date;
  v_ligacao uuid; v_lead jsonb; prm record; v_hoje date; v_gestor boolean;
begin
  if not public.is_equipe_ativa() then raise exception 'acesso negado'; end if;

  select c.unidade_id, c.posto_afericao, c.data_ultima_afericao
    into v_unidade, v_posto_ant, v_data_ant
    from public.caminhoneiros c where c.id = p_lead;
  if v_unidade is null then raise exception 'lead nao encontrado'; end if;

  if not (public.is_admin() or v_unidade = public.unidade_do_usuario()) then
    raise exception 'acesso negado';
  end if;

  v_hoje := (now() at time zone 'America/Sao_Paulo')::date;
  if p_data is not null and p_data > v_hoje then
    raise exception 'a data da afericao nao pode ser no futuro';
  end if;

  select * into prm from public.parametros_pontos where id = 1;
  v_gestor := public.is_admin() or public.is_admin_unidade();

  -- 0118: data retroativa além do limite só com o gestor
  if p_marcar_aferido and p_data is not null and not v_gestor
     and p_data < v_hoje - prm.retroativo_dias then
    raise exception 'aferição com data de % (há % dias): a operadora só registra até % dias para trás. Peça ao gestor da unidade para registrar.',
      to_char(p_data, 'DD/MM/YYYY'), v_hoje - p_data, prm.retroativo_dias;
  end if;

  select u.posto_afericao into v_posto_unidade from public.unidades u where u.id = v_unidade;

  -- 0113h + 0118: a mesma aferição não entra duas vezes (30 dias, todos);
  -- reaferição a menos de reafericao_dias só pelo gestor
  if p_marcar_aferido and p_data is not null then
    declare v_dup record;
    begin
      select p.data_afericao, e.nome, l.created_at, abs(p.data_afericao - p_data) as dif into v_dup
        from public.ligacoes l
        join public.pontos p on p.ligacao_id = l.id
        left join public.equipe e on e.user_id = l.operador_id
       where l.caminhoneiro_id = p_lead and l.resultado = 'aferido'
         and abs(p.data_afericao - p_data) <= greatest(prm.reafericao_dias, 30)
       order by abs(p.data_afericao - p_data) asc, l.created_at desc limit 1;
      if found and (v_dup.dif <= 30 or not v_gestor) then
        raise exception 'este caminhão já tem aferição registrada em % por % (em %). Uma nova só entra depois de % dias — se a anterior estiver errada, use "Desfazer aferição"; se o tacógrafo foi aferido de novo mesmo, o gestor da unidade registra.',
          to_char(v_dup.data_afericao, 'DD/MM/YYYY'), coalesce(v_dup.nome, 'alguém da equipe'),
          to_char(v_dup.created_at at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), prm.reafericao_dias;
      end if;
    end;
  end if;

  if p_marcar_aferido then
    update public.caminhoneiros
       set data_ultima_afericao = p_data,
           status = 'aferido',
           posto_afericao = coalesce(v_posto_unidade, posto_afericao),
           updated_at = now()
     where id = p_lead;

    insert into public.ligacoes (caminhoneiro_id, unidade_id, operador_id, canal, resultado, notas)
    values (p_lead, v_unidade, auth.uid(), 'presencial', 'aferido',
            nullif(btrim(coalesce(p_notas, '')), ''))
    returning id into v_ligacao;

    if p_data is not null then
      perform public.pontuar_afericao(p_lead, p_data, v_ligacao, v_posto_ant, v_data_ant);
    end if;
  else
    update public.caminhoneiros
       set data_ultima_afericao = p_data, updated_at = now()
     where id = p_lead;
  end if;

  select (to_jsonb(c) - 'documento') into v_lead from public.caminhoneiros c where c.id = p_lead;
  return v_lead;
end $function$;

-- ---------------------------------------------------------------------------
-- registrar_afericao_frota: as mesmas duas travas
-- ---------------------------------------------------------------------------
create or replace function public.registrar_afericao_frota(p_lead uuid, p_data date default null, p_notas text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_unidade uuid; v_emp uuid; v_data date; v_anterior date; v_placa text;
  v_posto_ant text; v_posto_unidade text; v_ligacao uuid;
  prm record; v_hoje date; v_gestor boolean;
begin
  if not public.is_equipe_ativa() then raise exception 'acesso negado'; end if;

  select c.unidade_id, c.empresa_id, c.data_ultima_afericao, c.placa_veiculo, c.posto_afericao
    into v_unidade, v_emp, v_anterior, v_placa, v_posto_ant
    from public.caminhoneiros c where c.id = p_lead;

  if v_unidade is null then raise exception 'veiculo nao encontrado'; end if;
  if v_emp is null then
    raise exception 'este veiculo nao e de frota: use o botao Aferido na ficha do lead';
  end if;
  if not (public.is_admin() or v_unidade = public.unidade_do_usuario()) then
    raise exception 'acesso negado';
  end if;

  v_hoje := (now() at time zone 'America/Sao_Paulo')::date;
  v_data := coalesce(p_data, v_hoje);
  if v_data > v_hoje then
    raise exception 'data no futuro (%): confira o ano', to_char(v_data, 'DD/MM/YYYY');
  end if;
  if v_anterior is not null and v_data < v_anterior then
    raise exception 'a aferição anterior é de % — uma nova não pode ser anterior a ela',
      to_char(v_anterior, 'DD/MM/YYYY');
  end if;

  select * into prm from public.parametros_pontos where id = 1;
  v_gestor := public.is_admin() or public.is_admin_unidade();

  -- 0118: data retroativa além do limite só com o gestor
  if not v_gestor and v_data < v_hoje - prm.retroativo_dias then
    raise exception 'aferição da placa % com data de % (há % dias): a operadora só registra até % dias para trás. Peça ao gestor da unidade para registrar.',
      v_placa, to_char(v_data, 'DD/MM/YYYY'), v_hoje - v_data, prm.retroativo_dias;
  end if;

  select u.posto_afericao into v_posto_unidade from public.unidades u where u.id = v_unidade;

  -- 0113h + 0118
  declare v_dup record;
  begin
    select p.data_afericao, e.nome, l.created_at, abs(p.data_afericao - v_data) as dif into v_dup
      from public.ligacoes l
      join public.pontos p on p.ligacao_id = l.id
      left join public.equipe e on e.user_id = l.operador_id
     where l.caminhoneiro_id = p_lead and l.resultado = 'aferido'
       and abs(p.data_afericao - v_data) <= greatest(prm.reafericao_dias, 30)
     order by abs(p.data_afericao - v_data) asc, l.created_at desc limit 1;
    if found and (v_dup.dif <= 30 or not v_gestor) then
      raise exception 'a placa % já tem aferição registrada em % por % (em %). Uma nova só entra depois de % dias — se a anterior estiver errada, use "Desfazer aferição"; se o tacógrafo foi aferido de novo mesmo, o gestor da unidade registra.',
        v_placa, to_char(v_dup.data_afericao, 'DD/MM/YYYY'), coalesce(v_dup.nome, 'alguém da equipe'),
        to_char(v_dup.created_at at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), prm.reafericao_dias;
    end if;
  end;

  update public.caminhoneiros
     set data_ultima_afericao = v_data,
         posto_afericao = coalesce(v_posto_unidade, posto_afericao),
         updated_at = now()
   where id = p_lead;

  insert into public.ligacoes (caminhoneiro_id, unidade_id, operador_id, canal, resultado, notas)
  values (p_lead, v_unidade, auth.uid(), 'presencial', 'aferido',
          coalesce(p_notas, 'Aferição registrada na lista da frota.'))
  returning id into v_ligacao;

  perform public.pontuar_afericao(p_lead, v_data, v_ligacao, v_posto_ant, v_anterior);

  return jsonb_build_object(
    'data', v_data,
    'venc', (v_data + interval '2 years')::date,
    'anterior', v_anterior,
    'placa', v_placa);
end $function$;
