const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Configuração do CORS e JSON parser
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Configuração de conexão do PostgreSQL (Cloud SQL)
const pool = new Pool({
  host: '34.71.150.57',
  port: 5432,
  user: 'postgres',
  password: 'Postgresql@2026',
  database: 'base_modelo',
  ssl: false
});

// Testar conexão inicial
pool.connect((err, client, release) => {
  if (err) {
    console.error('Erro ao conectar ao banco de dados:', err.stack);
  } else {
    console.log('Conexão com o banco PostgreSQL no Cloud SQL estabelecida com sucesso!');
    release();
  }
});

// Helper para construir cláusulas WHERE dinâmicas e parâmetros
function buildWhere(query) {
  let clauses = [];
  let params = [];
  let idx = 1;

  if (query.startDate) {
    clauses.push(`b.data >= $${idx++}`);
    params.push(query.startDate);
  }
  if (query.endDate) {
    clauses.push(`b.data <= $${idx++}`);
    params.push(query.endDate);
  }
  if (query.project && query.project !== 'ALL') {
    clauses.push(`rf.projeto = $${idx++}`);
    params.push(query.project);
  }
  if (query.costCenter && query.costCenter !== 'ALL') {
    clauses.push(`rf.centrocusto = $${idx++}`);
    params.push(query.costCenter);
  }

  return {
    where: clauses.length > 0 ? ' AND ' + clauses.join(' AND ') : '',
    params
  };
}

// 1. Obter lista de Projetos
app.get('/api/projects', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT DISTINCT projeto as id, codigo, nome FROM financas.projetos WHERE nome IS NOT NULL ORDER BY nome;'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar projetos:', error);
    res.status(500).json({ error: 'Erro interno ao buscar projetos' });
  }
});

// 2. Obter lista de Centros de Custos
app.get('/api/cost-centers', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT DISTINCT centrocusto as id, codigo, descricao FROM financas.centroscustos WHERE descricao IS NOT NULL ORDER BY descricao;'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar centros de custos:', error);
    res.status(500).json({ error: 'Erro interno ao buscar centros de custos' });
  }
});

// 3. Obter Indicadores e Gráficos (Dashboard)
app.get('/api/indicators', async (req, res) => {
  try {
    const { where, params } = buildWhere(req.query);

    // Consulta dos Cards
    const cardsQuery = `
      SELECT 
        COALESCE(SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) FILTER (WHERE t.sinal = 0), 0) as receita_total,
        COALESCE(COUNT(DISTINCT b.id) FILTER (WHERE t.sinal = 0), 0) as receita_transacoes,
        
        COALESCE(SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) FILTER (WHERE t.sinal = 1), 0) as despesa_total,
        COALESCE(COUNT(DISTINCT b.id) FILTER (WHERE t.sinal = 1), 0) as despesa_transacoes,
        
        COALESCE(SUM((COALESCE(b.valorjuros, 0) + COALESCE(b.valormulta, 0)) * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)), 0) as acrescimos_total,
        
        COALESCE(SUM(COALESCE(b.descontos, 0) * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) FILTER (WHERE t.sinal = 1), 0) as descontos_obtidos
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      LEFT JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      WHERE 1=1 ${where};
    `;

    // Consulta do Gráfico Mensal
    const monthlyQuery = `
      SELECT 
        (to_char((b.data)::timestamp with time zone, 'YYYY'))::integer as ano,
        (to_char((b.data)::timestamp with time zone, 'MM'))::integer as mes,
        COALESCE(SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) FILTER (WHERE t.sinal = 0), 0) as receitas,
        COALESCE(SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) FILTER (WHERE t.sinal = 1), 0) as despesas
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      LEFT JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      WHERE 1=1 ${where}
      GROUP BY ano, mes
      ORDER BY ano, mes;
    `;

    // Consulta do Gráfico de Origem
    const originQuery = `
      SELECT 
        CASE 
          WHEN t.origem = 0 THEN 'MANUTENÇÃO'
          WHEN t.origem = 1 THEN 'PEDIDO'
          WHEN t.origem = 2 THEN 'RECIBO SERVIÇO'
          WHEN t.origem = 3 THEN 'COBRANÇA'
          WHEN t.origem = 4 THEN 'SCRITTA'
          WHEN t.origem = 5 THEN 'NF SERVIÇO'
          WHEN t.origem = 6 THEN 'NF ELETRÔNICA'
          WHEN t.origem = 7 THEN 'LANÇAMENTO FISCAL'
          WHEN t.origem = 8 THEN 'NOTAS SCRITTA'
          WHEN t.origem = 25 THEN 'RENEGOCIAÇÃO'
          WHEN t.origem = 29 THEN 'CONTRATO DE LOCAÇÃO'
          ELSE 'OUTROS'
        END as origem_titulo,
        CASE WHEN t.sinal = 0 THEN 'RECEBER' ELSE 'PAGAR' END as tipo,
        SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as total_valor
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      LEFT JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      WHERE 1=1 ${where}
      GROUP BY t.origem, t.sinal
      ORDER BY total_valor DESC;
    `;

    const [cardsResult, monthlyResult, originResult] = await Promise.all([
      pool.query(cardsQuery, params),
      pool.query(monthlyQuery, params),
      pool.query(originQuery, params)
    ]);

    res.json({
      cards: cardsResult.rows[0],
      monthly: monthlyResult.rows,
      origin: originResult.rows
    });
  } catch (error) {
    console.error('Erro ao buscar indicadores:', error);
    res.status(500).json({ error: 'Erro interno ao buscar indicadores contábeis' });
  }
});

// 4. Detalhamento para os Modais
app.get('/api/details', async (req, res) => {
  try {
    const { where, params } = buildWhere(req.query);
    const metric = req.query.metric;

    let metricFilter = '';
    if (metric === 'recebidas') {
      metricFilter = ' AND t.sinal = 0';
    } else if (metric === 'pagas') {
      metricFilter = ' AND t.sinal = 1';
    } else if (metric === 'acrescimos') {
      metricFilter = ' AND (b.valorjuros > 0 OR b.valormulta > 0)';
    } else if (metric === 'descontos') {
      metricFilter = ' AND b.descontos > 0 AND t.sinal = 1';
    }

    const detailsQuery = `
      SELECT 
        b.data,
        b.documento,
        COALESCE(
          CASE 
            WHEN (COALESCE(pe.nome, c.razaosocial, f.razaosocial, hi.nomecliente, co.nome) IS NOT NULL) THEN 
              COALESCE(pe.nome, c.razaosocial, f.razaosocial, hi.nomecliente, co.nome) || 
              CASE 
                WHEN NULLIF(COALESCE(pe.cnpj, pe.cpf, c.cnpj, f.cnpj, hi.codigocliente, co.cpf), '') IS NOT NULL THEN 
                  ' - ' || COALESCE(pe.cnpj, pe.cpf, c.cnpj, f.cnpj, hi.codigocliente, co.cpf)
                ELSE ''
              END
            ELSE b.favorecido
          END, 
          'Não informado'
        ) as favorecido,
        CASE WHEN t.sinal = 0 THEN 'RECEBER' ELSE 'PAGAR' END as tipo,
        (b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as valor_rateado,
        b.valor as valor_original,
        COALESCE(b.descontos * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END), 0) as desconto_rateado,
        COALESCE((b.valorjuros + b.valormulta) * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END), 0) as penalidade_rateada
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      LEFT JOIN ns.pessoas pe ON t.id_pessoa = pe.id
      LEFT JOIN importacao.cliente_v1 c ON t.id_pessoa = c.nsj_participante_id
      LEFT JOIN importacao.fornecedor_v1 f ON t.id_pessoa = f.nsj_participante_id
      LEFT JOIN ns.contatos co ON t.id_pessoa = co.id_pessoa
      LEFT JOIN financas.historicosanalisesinadimplencias hi ON t.id_pessoa = hi.cliente
      LEFT JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      WHERE 1=1 ${where} ${metricFilter}
      ORDER BY b.data DESC, b.created_at DESC
      LIMIT 100;
    `;

    const result = await pool.query(detailsQuery, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar detalhes:', error);
    res.status(500).json({ error: 'Erro interno ao buscar detalhes' });
  }
});

// 5. Cenários Orçamentários
app.get('/api/budget-scenarios', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT cenarioorcamentario as id, codigo, descricao, ano FROM financas.cenariosorcamentarios ORDER BY ano DESC, descricao;'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar cenários:', error);
    res.status(500).json({ error: 'Erro interno ao buscar cenários' });
  }
});

// 6. Lista de Orçamentos
app.get('/api/budgets', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT orcamento as id, descricao, cenarioorcamentario FROM financas.orcamentos ORDER BY descricao;'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar orçamentos:', error);
    res.status(500).json({ error: 'Erro interno ao buscar orçamentos' });
  }
});

// 7. Execução Orçamentária (Orçado vs Realizado)
app.get('/api/budget-execution', async (req, res) => {
  const { budget, year } = req.query;
  if (!budget || !year) {
    return res.status(400).json({ error: 'Parâmetros budget e year são obrigatórios' });
  }

  try {
    const query = `
      WITH Orcado AS (
          SELECT 
              cf.codigo,
              cf.descricao,
              cf.paiid,
              ico.mes,
              SUM(ico.valor) as orcado
          FROM financas.itenscenariosorcamentarios ico
          JOIN financas.classificacoesfinanceiras cf ON ico.classificacaofinanceira = cf.classificacaofinanceira
          WHERE ico.orcamento = $1 AND ico.ano = $2
          GROUP BY cf.codigo, cf.descricao, cf.paiid, ico.mes
      ),
      Realizado AS (
          SELECT 
              cf.codigo,
              cf.descricao,
              cf.paiid,
              (to_char((b.data)::timestamp with time zone, 'MM'))::integer as mes,
              SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as realizado
          FROM financas.baixas b
          JOIN financas.titulos t ON b.id_titulo = t.id
          JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
          JOIN financas.classificacoesfinanceiras cf ON rf.classificacaofinanceira = cf.classificacaofinanceira
          WHERE (to_char((b.data)::timestamp with time zone, 'YYYY'))::integer = $2
          GROUP BY cf.codigo, cf.descricao, cf.paiid, mes
      )
      SELECT 
          COALESCE(o.codigo, r.codigo) as codigo,
          COALESCE(o.descricao, r.descricao) as descricao,
          COALESCE(o.paiid, r.paiid) as paiid,
          COALESCE(o.mes, r.mes) as mes,
          COALESCE(o.orcado, 0) as orcado,
          COALESCE(r.realizado, 0) as realizado
      FROM Orcado o
      FULL OUTER JOIN Realizado r ON o.codigo = r.codigo AND o.mes = r.mes
      ORDER BY codigo, mes;
    `;

    const result = await pool.query(query, [budget, parseInt(year)]);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro ao buscar execução orçamentária:', error);
    res.status(500).json({ error: 'Erro interno ao buscar execução orçamentária' });
  }
});

// 8. Fluxo de Caixa por Projeto
app.get('/api/cashflow-project', async (req, res) => {
  const { year } = req.query;
  if (!year) {
    return res.status(400).json({ error: 'Parâmetro year é obrigatório' });
  }

  try {
    const query = `
      SELECT 
          p.codigo as projeto_codigo,
          COALESCE(p.nome, 'Não definido') as projeto_nome,
          t.sinal as tipo_sinal, 
          (to_char((b.data)::timestamp with time zone, 'MM'))::integer as mes,
          SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as valor
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      JOIN financas.projetos p ON rf.projeto = p.projeto
      WHERE (to_char((b.data)::timestamp with time zone, 'YYYY'))::integer = $1
      GROUP BY p.codigo, p.nome, t.sinal, mes
      ORDER BY tipo_sinal, p.nome, mes;
    `;
    const result = await pool.query(query, [parseInt(year)]);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro no fluxo de caixa de projetos:', error);
    res.status(500).json({ error: 'Erro interno ao buscar fluxo de caixa' });
  }
});

// 9. Fluxo de Caixa por Classificação
app.get('/api/cashflow-classification', async (req, res) => {
  const { year } = req.query;
  if (!year) {
    return res.status(400).json({ error: 'Parâmetro year é obrigatório' });
  }

  try {
    const query = `
      SELECT 
          cf.codigo as class_codigo,
          cf.descricao as class_nome,
          t.sinal as tipo_sinal, 
          (to_char((b.data)::timestamp with time zone, 'MM'))::integer as mes,
          SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as valor
      FROM financas.baixas b
      JOIN financas.titulos t ON b.id_titulo = t.id
      JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR (t.documentorateado IS NOT NULL AND rf.documentorateado = t.documentorateado))
      JOIN financas.classificacoesfinanceiras cf ON rf.classificacaofinanceira = cf.classificacaofinanceira
      WHERE (to_char((b.data)::timestamp with time zone, 'YYYY'))::integer = $1
      GROUP BY cf.codigo, cf.descricao, t.sinal, mes
      ORDER BY tipo_sinal, cf.codigo, mes;
    `;
    const result = await pool.query(query, [parseInt(year)]);
    res.json(result.rows);
  } catch (error) {
    console.error('Erro no fluxo de caixa por classificação:', error);
    res.status(500).json({ error: 'Erro interno ao buscar fluxo de caixa' });
  }
});

// 10. Chatbot de Insights Contábeis e Dashboards sob demanda
app.post('/api/chat', async (req, res) => {
  try {
    const { message } = req.body;
    if (!message) return res.status(400).json({ error: 'Mensagem vazia' });

    const normalized = message.toLowerCase();
    let reply = "";
    let dataBlock = null;

    // Cenário 1: Resumo do Saldo Líquido
    if (normalized.includes('saldo') || normalized.includes('resumo') || normalized.includes('lucratividade') || normalized.includes('lucro')) {
      const q = `
        SELECT 
          COALESCE(SUM(b.valor) FILTER (WHERE t.sinal = 0), 0) as receitas,
          COALESCE(SUM(b.valor) FILTER (WHERE t.sinal = 1), 0) as despesas,
          COUNT(b.id) as total_transacoes
        FROM financas.baixas b
        JOIN financas.titulos t ON b.id_titulo = t.id;
      `;
      const result = await pool.query(q);
      const { receitas, despesas, total_transacoes } = result.rows[0];
      const receitasNum = parseFloat(receitas);
      const despesasNum = parseFloat(despesas);
      const saldo = receitasNum - despesasNum;
      
      reply = `Aqui está o resumo financeiro atualizado extraído diretamente do banco de dados:
- **Total de Receitas (Entradas):** R$ ${receitasNum.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
- **Total de Despesas (Saídas):** R$ ${despesasNum.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
- **Saldo Líquido Geral:** **R$ ${saldo.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}** (${saldo >= 0 ? 'Lucro' : 'Prejuízo'})
- **Total de Baixas Processadas:** ${total_transacoes} transações.`;

      dataBlock = {
        type: 'kpis',
        data: { receitas: receitasNum, despesas: despesasNum, saldo }
      };
    }
    // Cenário 2: Projetos com maior gasto / custo
    else if (normalized.includes('projeto') && (normalized.includes('gasto') || normalized.includes('custo') || normalized.includes('despesa') || normalized.includes('maior') || normalized.includes('ranking'))) {
      const q = `
        SELECT 
          p.nome as projeto_nome,
          SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as total_despesa,
          COUNT(DISTINCT b.id) as transacoes
        FROM financas.baixas b
        JOIN financas.titulos t ON b.id_titulo = t.id
        JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR rf.documentorateado = t.documentorateado)
        JOIN financas.projetos p ON rf.projeto = p.projeto
        WHERE t.sinal = 1
        GROUP BY p.nome
        ORDER BY total_despesa DESC;
      `;
      const result = await pool.query(q);
      
      if (result.rows.length > 0) {
        reply = `O projeto com **maior despesa acumulada** é o **${result.rows[0].projeto_nome}**, registrando um total de **R$ ${parseFloat(result.rows[0].total_despesa).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}**.
 
Abaixo está o ranking completo de despesas por projeto:`;
        
        result.rows.forEach((row, i) => {
          reply += `\n${i+1}. **${row.projeto_nome}**: R$ ${parseFloat(row.total_despesa).toLocaleString('pt-BR', { minimumFractionDigits: 2 })} (${row.transacoes} baixas)`;
        });
        
        dataBlock = {
          type: 'bar-chart',
          title: 'Despesas por Projeto',
          labels: result.rows.map(r => r.projeto_nome),
          values: result.rows.map(r => parseFloat(r.total_despesa))
        };
      } else {
        reply = "Não encontrei registros de despesas vinculadas a projetos.";
      }
    }
    // Cenário 3: Listagem de Projetos (se perguntar quais projetos, listar projetos, etc.)
    else if (normalized.includes('projeto') && (normalized.includes('listar') || normalized.includes('lista') || normalized.includes('quais') || normalized.includes('todos'))) {
      const q = `SELECT DISTINCT nome FROM financas.projetos WHERE nome IS NOT NULL ORDER BY nome;`;
      const result = await pool.query(q);
      if (result.rows.length > 0) {
        reply = `Encontrei **${result.rows.length} projetos** cadastrados no sistema:\n\n` + 
          result.rows.map((r, i) => `${i+1}. **${r.nome}**`).join('\n');
      } else {
        reply = "Não encontrei nenhum projeto cadastrado no sistema.";
      }
    }
    // Cenário 4: Centros de Custos com maior valor
    else if ((normalized.includes('centro') || normalized.includes('cc') || normalized.includes('custo')) && (normalized.includes('gasto') || normalized.includes('maior') || normalized.includes('distribuição') || normalized.includes('divisão') || normalized.includes('valor') || normalized.includes('total'))) {
      const q = `
        SELECT 
          cc.descricao as cc_nome,
          SUM(b.valor * (COALESCE(rf.valor, t.valor) / CASE WHEN t.valor = 0 THEN 1 ELSE t.valor END)) as total_valor,
          COUNT(DISTINCT b.id) as transacoes
        FROM financas.baixas b
        JOIN financas.titulos t ON b.id_titulo = t.id
        JOIN financas.rateiosfinanceiros rf ON (rf.idtituloorigem = t.id OR rf.documentorateado = t.documentorateado)
        JOIN financas.centroscustos cc ON rf.centrocusto = cc.centrocusto
        GROUP BY cc.descricao
        ORDER BY total_valor DESC;
      `;
      const result = await pool.query(q);
      
      if (result.rows.length > 0) {
        reply = `Aqui está a distribuição de valores por **Centro de Custo**:`;
        result.rows.forEach((row, i) => {
          reply += `\n${i+1}. **${row.cc_nome}**: R$ ${parseFloat(row.total_valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })} (${row.transacoes} transações)`;
        });
        
        dataBlock = {
          type: 'pie-chart',
          title: 'Distribuição por Centro de Custo',
          labels: result.rows.map(r => r.cc_nome),
          values: result.rows.map(r => parseFloat(r.total_valor))
        };
      } else {
        reply = "Não encontrei dados de centros de custos no banco de dados.";
      }
    }
    // Cenário 5: Listagem de Centros de Custos
    else if (normalized.includes('centro') || normalized.includes('cc') || normalized.includes('custo')) {
      const q = `SELECT DISTINCT descricao FROM financas.centroscustos WHERE descricao IS NOT NULL ORDER BY descricao;`;
      const result = await pool.query(q);
      if (result.rows.length > 0) {
        reply = `Encontrei **${result.rows.length} centros de custos** cadastrados:\n\n` + 
          result.rows.map((r, i) => `${i+1}. **${r.descricao}**`).join('\n');
      } else {
        reply = "Não encontrei nenhum centro de custo cadastrado.";
      }
    }
    // Cenário 6: Listagem de Clientes
    else if (normalized.includes('cliente')) {
      const q = `SELECT DISTINCT razaosocial, cnpj FROM importacao.cliente_v1 WHERE razaosocial IS NOT NULL ORDER BY razaosocial LIMIT 15;`;
      const result = await pool.query(q);
      if (result.rows.length > 0) {
        reply = `Aqui estão alguns dos **clientes** cadastrados no sistema (exibindo os primeiros 15):\n\n` + 
          result.rows.map((r, i) => `${i+1}. **${r.razaosocial}** ${r.cnpj ? `(CNPJ: ${r.cnpj})` : ''}`).join('\n');
      } else {
        reply = "Não encontrei clientes cadastrados.";
      }
    }
    // Cenário 7: Listagem de Fornecedores
    else if (normalized.includes('fornecedor') || normalized.includes('provedor')) {
      const q = `SELECT DISTINCT razaosocial, cnpj FROM importacao.fornecedor_v1 WHERE razaosocial IS NOT NULL ORDER BY razaosocial LIMIT 15;`;
      const result = await pool.query(q);
      if (result.rows.length > 0) {
        reply = `Aqui estão alguns dos **fornecedores** cadastrados no sistema (exibindo os primeiros 15):\n\n` + 
          result.rows.map((r, i) => `${i+1}. **${r.razaosocial}** ${r.cnpj ? `(CNPJ: ${r.cnpj})` : ''}`).join('\n');
      } else {
        reply = "Não encontrei fornecedores cadastrados.";
      }
    }
    // Cenário 8: Saudações e Small Talk
    else if (/\b(oi|olá|ola|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|ajuda|ajudar|funciona|como\s+você)\b/i.test(normalized)) {
      reply = `Olá! Eu sou o assistente virtual da **Implement IT Solution**. Estou aqui para analisar os dados contábeis em tempo real e fornecer insights.

Você pode me perguntar sobre:
* **Saldo Geral / Lucratividade**: *"Qual o resumo do saldo líquido?"*
* **Custos por Projeto**: *"Quais projetos possuem os maiores custos?"* ou *"Listar projetos"*
* **Centros de Custo**: *"Como está a divisão por centro de custo?"* ou *"Listar centros de custo"*
* **Clientes e Fornecedores**: *"Listar fornecedores"* ou *"Listar clientes"*
* **Lançamentos e Baixas**: *"Mostrar detalhes de lançamentos"*`;
    }
    // Cenário 9: Fallback inteligente e educado para qualquer outra pergunta aleatória
    else {
      reply = `Como assistente inteligente de contabilidade da **Implement IT Solution**, analisei sua pergunta: *"${message}"*.

Atualmente, minha base de conhecimento está focada no banco de dados financeiro do sistema (saldos, receitas, despesas, juros, descontos, projetos, centros de custo, clientes e fornecedores).

Fique à vontade para me perguntar sobre esses temas ou tente usar um dos exemplos abaixo:
* *"Qual o resumo do saldo líquido?"*
* *"Quais projetos têm as maiores despesas?"*
* *"Listar os centros de custo"*
* *"Listar fornecedores cadastrados"*
* *"Quem são os clientes?"*`;
    }

    res.json({ reply, dataBlock });
  } catch (error) {
    console.error('Erro no chatbot:', error);
    res.status(500).json({ error: 'Erro interno ao processar chat' });
  }
});

// Inicializar Servidor
app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
