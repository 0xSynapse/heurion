# 做法 B–E：智能体改稿（同一个智能体循环、同一个模型，差别只在工具层）
#   skill    ：Claude docx 技能（Apache 2.0）——模型读技能说明，用 shell 解包、改 XML、重新打包；每条命令都在 macOS 沙箱里执行（禁止联网，只能写本篇工作目录）
#   gongrzhe ：GongRzhe Office-Word-MCP-Server 1.1.11（python-docx）
#   ronin    ：SecurityRonin docx-mcp-server 0.7.4（支持修订；须 mcp<2）
#   heurion  ：Heurion 的 MCP 服务（本地进程，来源规则开启，见 heurion_bridge.mts），做完后导出 Word
# 每个任务一次独立对话（像医生逐条提要求），任务依次在同一份稿件上做；模型与调用方式与线上相同（deepseek-flash、temperature 0、默认开深度思考）。
# 第二组与对抗组任务（--taskset b / c）给外部工具组配备与 Heurion 对等的文献检索、摘要（2400 字）、开放获取全文（oa_fulltext）与 DOI 核验（doi_lookup）工具。
# MCP 服务器自带的使用说明放进系统提示（与真实客户端一致）。
# 用法：DEEPSEEK_API_KEY=... python3 run_agent.py <skill|gongrzhe|ronin|heurion> [编号 ...] [--taskset a|b] [--workers 4] [--max-turns 30] [--doctor]
#   环境变量：DOCX_SKILL_DIR（docx 技能目录）、BENCH_ENV（虚拟环境所在目录，默认 <ROOT>/env）、HEURION_PLATFORM_DIR（apps/platform）
import json, os, re, shutil, ssl, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0, os.path.dirname(__file__))
import score
from mcp_client import MCP

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATASET = os.path.normpath(os.path.join(ROOT, '..', 'dataset'))
USE_OUT = os.path.isdir(os.path.join(ROOT, 'out'))
CORPUS_DIR = os.path.join(ROOT, 'out') if USE_OUT else os.path.join(DATASET, 'corpus')
ENV = os.environ.get('BENCH_ENV', os.path.join(ROOT, 'env'))


def run_out_dir(cid, arm_dir):
    return os.path.join(ROOT, 'out', cid, 'runs', arm_dir) if USE_OUT else os.path.join(DATASET, 'runs', cid, arm_dir)
UPSTREAM = os.environ.get('DEEPSEEK_UPSTREAM_URL', 'https://api.deepseek.com/anthropic/v1/messages')
SKILL_DIR = os.environ.get('DOCX_SKILL_DIR', '')
PLATFORM = os.environ.get('HEURION_PLATFORM_DIR', os.path.normpath(os.path.join(ROOT, '..', '..', 'apps', 'platform')))
BRIDGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'heurion_bridge.mts')
SERVERS = {'gongrzhe': [os.path.join(ENV, 'gongrzhe/bin/word_mcp_server')], 'ronin': [os.path.join(ENV, 'ronin/bin/docx-mcp-server')]}


def _make_ssl_ctx():
    ctx = ssl.create_default_context()
    if not ssl.get_default_verify_paths().cafile or not ctx.cert_store_stats().get('x509_ca'):
        for ca in (
            os.environ.get('SSL_CERT_FILE'),
            '/etc/ssl/cert.pem',
            '/opt/homebrew/etc/ca-certificates/cert.pem',
            '/opt/homebrew/etc/openssl@3/cert.pem',
        ):
            if ca and os.path.exists(ca):
                ctx.load_verify_locations(cafile=ca)
                break
    return ctx


_SSL_CTX = _make_ssl_ctx()


def ask(model, system, messages, tools):
    body = json.dumps({'model': model, 'max_tokens': 16000, 'temperature': 0, 'system': system, 'messages': messages, 'tools': tools}).encode()
    for attempt in range(4):
        try:
            req = urllib.request.Request(UPSTREAM, body, {'Content-Type': 'application/json', 'x-api-key': os.environ['DEEPSEEK_API_KEY'], 'anthropic-version': '2023-06-01'})
            return json.loads(urllib.request.urlopen(req, timeout=600, context=_SSL_CTX).read())
        except Exception:
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


# —— 沙箱 shell（skill 组） ——
def sandbox_profile(work):
    # 默认允许读；禁止联网；只允许写本篇工作目录与系统临时目录
    return f'''(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (subpath "{work}") (subpath "/private/var/folders") (literal "/dev/null") (literal "/dev/tty"))
'''


MEM_LIMIT = 4 * 2**30  # 一条命令（连同它启动的全部子进程）最多用 4 GB


def group_rss(pgid):
    """进程组内全部进程的常驻内存之和（字节）"""
    out = subprocess.run(['ps', '-A', '-o', 'pgid=,rss='], capture_output=True, text=True).stdout
    return sum(int(r) * 1024 for g, r in (l.split() for l in out.splitlines() if l.strip()) if int(g) == pgid)


def run_shell(work, cmd, timeout=180):
    """在沙箱里跑一条命令。命令放进独立的进程组：超时或整组内存超过 MEM_LIMIT 时整组杀掉。
    （以前超时只杀 shell，它启动的 pandoc 成了孤儿进程继续涨内存——pandoc 把 .bak 备份当 Markdown 解析会无限吃内存，
    两次把机器拖到看门狗重启，见 2026-11-14 的崩溃报告。）"""
    prof = os.path.join(work, '.sandbox.sb')
    env = {'PATH': f'{ENV}/skill/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin', 'HOME': work, 'LANG': 'en_US.UTF-8'}
    p = subprocess.Popen(['sandbox-exec', '-f', prof, '/bin/bash', '-c', cmd], cwd=work, env=env, stdin=subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    t0, killed = time.time(), None
    while True:
        try:
            stdout, stderr = p.communicate(timeout=0.5)
            break
        except subprocess.TimeoutExpired:
            pass
        if time.time() - t0 > timeout:
            killed = f'命令超时（{timeout} 秒）'
        elif group_rss(p.pid) > MEM_LIMIT:
            killed = f'命令内存超过 {MEM_LIMIT // 2**30} GB，已终止'
        if killed:
            try:
                os.killpg(p.pid, 9)
            except ProcessLookupError:
                pass
            p.communicate()
            return killed, True
    out = (stdout + ('\n[stderr]\n' + stderr if stderr.strip() else '')).strip()
    return (out[:12000] + ('\n…（输出过长已截断）' if len(out) > 12000 else '')) or f'(exit {p.returncode})', p.returncode != 0


def _http_get(url, timeout=30):
    return subprocess.run(['curl', '-sS', '-m', str(timeout), url], capture_output=True).stdout


def epmc(query, n=5):
    q = urllib.parse.quote(query)
    raw = _http_get(f'https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core&pageSize={n}&query={q}', 40)
    try:
        rs = json.loads(raw)['resultList']['result']
    except Exception:
        return '检索失败'
    out = []
    for r in rs:
        ab = re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', r.get('abstractText', ''))).strip()[:2400]
        journal = r.get('journalTitle', '') or r.get('journalInfo', {}).get('journal', {}).get('title', '')
        out.append(f"- {r.get('authorString', '')[:120]} {r.get('title', '')} {journal} {r.get('pubYear', '')}. DOI: {r.get('doi', '-')} PMID: {r.get('pmid', '-')}\n  摘要：{ab}")
    return '\n'.join(out) or '没有结果'


def _strip_xml_tags(raw):
    return re.sub(r'<[^>]+>', '', raw)


def _remove_xml_element(raw, tag_name):
    return re.sub(rf'<{tag_name}\b[^>]*>[\s\S]*?</{tag_name}\s*>', '', raw, flags=re.I)


def extract_from_pmc_xml(xml_raw):
    """从 PMC 开放获取 JATS XML 提取正文、表格（带表头切片）与图注（与 Heurion fulltext.ts 对等）。"""
    parts = []
    tm = re.search(r'<article-title\b[^>]*>([\s\S]*?)</article-title>', xml_raw, re.I)
    if tm:
        title = re.sub(r'\s+', ' ', _strip_xml_tags(tm.group(1))).strip()
        if title:
            parts.append(title)
    am = re.search(r'<abstract\b[^>]*>([\s\S]*?)</abstract>', xml_raw, re.I)
    if am:
        abst = re.sub(r'\s+', ' ', _strip_xml_tags(am.group(1))).strip()
        if abst:
            parts.append(f'Abstract: {abst}')

    bm = re.search(r'<body\b[^>]*>([\s\S]*?)</body>', xml_raw, re.I)
    body = bm.group(1) if bm else xml_raw
    clean_body = _remove_xml_element(_remove_xml_element(body, 'table-wrap'), 'fig')
    for pm in re.finditer(r'<p\b[^>]*>([\s\S]*?)</p>', clean_body, re.I):
        pt = re.sub(r'\s+', ' ', _strip_xml_tags(pm.group(1))).strip()
        if len(pt) >= 40:
            parts.append(pt)

    for twm in re.finditer(r'<table-wrap\b[^>]*>([\s\S]*?)</table-wrap>', xml_raw, re.I):
        tw = twm.group(1)
        lm = re.search(r'<label>([\s\S]*?)</label>', tw, re.I)
        cm = re.search(r'<caption>([\s\S]*?)</caption>', tw, re.I)
        label = _strip_xml_tags(lm.group(1)).strip() if lm else 'Table'
        caption = re.sub(r'\s+', ' ', _strip_xml_tags(cm.group(1))).strip() if cm else ''
        rows = []
        for trm in re.finditer(r'<tr\b[^>]*>([\s\S]*?)</tr>', tw, re.I):
            cells = [re.sub(r'\s+', ' ', _strip_xml_tags(cm2.group(1))).strip() for cm2 in re.finditer(r'<(?:th|td)\b[^>]*>([\s\S]*?)</(?:th|td)>', trm.group(1), re.I)]
            if cells:
                rows.append(' | '.join(cells))
        if rows:
            hdr_n = min(2, len(rows))
            hdr = '\n'.join(rows[:hdr_n])
            data_rows = rows[hdr_n:]
            if len(data_rows) <= 6:
                parts.append(f'[{label}: {caption}]\n' + '\n'.join(rows))
            else:
                for i in range(0, len(data_rows), 5):
                    part_num = i // 5 + 1
                    batch = data_rows[i:i + 5]
                    parts.append(f'[{label} (Part {part_num}): {caption}]\n{hdr}\n' + '\n'.join(batch))

    for figm in re.finditer(r'<fig\b[^>]*>([\s\S]*?)</fig>', xml_raw, re.I):
        fig = figm.group(1)
        lm = re.search(r'<label>([\s\S]*?)</label>', fig, re.I)
        cm = re.search(r'<caption>([\s\S]*?)</caption>', fig, re.I)
        label = _strip_xml_tags(lm.group(1)).strip() if lm else 'Figure'
        caption = re.sub(r'\s+', ' ', _strip_xml_tags(cm.group(1))).strip() if cm else ''
        if caption:
            parts.append(f'[{label}: {caption}]')

    return '\n\n'.join(parts)


_STOP = set('about above after again also among and are been before being both but can could did does during each even from further had has have having here into its itself just like many more most much must not only other over same should since some such than that their them then there these they this those through thus under until very was were what when where which while who whom will with within without would study studies patients participants trial trials data showed shown found reported results compared group groups treatment'.split())


def _words(s):
    return {w[:6] for w in re.findall(r'[a-z][a-z0-9-]{3,}', s.lower()) if w not in _STOP}


def _numbers(s):
    s = re.sub(r'(\d)·(\d)', r'\1.\2', s)
    return {n for n in re.findall(r'\d+(?:\.\d+)?', s) if not re.match(r'^(19|20)\d\d$', n)}


def relevant_passages(text, sentence, max_chars=4000, max_passages=6):
    """全文里与查询句最相关的段落（数字命中 +3、实词词干 +1，与 Heurion relevantPassages 一致）。"""
    body = re.split(r'\n\s*(?:REFERENCES|References|Bibliography)\s*\n', text, maxsplit=1)[0]
    raw_paras = re.split(r'\n\s*\n|\n(?=[A-Z][^\n|]{0,80}\n)', body)
    paras = []
    for p in raw_paras:
        if ' | ' in p and '\n' in p:
            p2 = '\n'.join(l.strip() for l in p.split('\n') if l.strip())
        else:
            p2 = re.sub(r'\s+', ' ', p).strip()
        if len(p2) >= 50:
            paras.append(p2)
    sw, sn = _words(sentence), _numbers(sentence)
    if not sw and not sn:
        return []
    scored = []
    for i, p in enumerate(paras):
        pw, pn = _words(p), _numbers(p)
        sc = 3 * sum(1 for n in sn if n in pn) + sum(1 for w in sw if w in pw)
        if sc >= 3:
            scored.append((sc, -i, p))
    scored.sort(reverse=True)
    out, used = [], 0
    for _, _, p in scored:
        if len(out) >= max_passages:
            break
        piece = (p[:900] + '…') if len(p) > 900 else p
        if used + len(piece) > max_chars:
            continue
        out.append(piece)
        used += len(piece)
    return out


_FT_CACHE = {}


def fetch_oa_fulltext(doi, query=''):
    norm = re.sub(r'^https?://(?:dx\.)?doi\.org/', '', doi.strip(), flags=re.I)
    if not norm:
        return json.dumps({'error': 'bad_doi', 'message': 'DOI 为空'}), True
    key = norm.lower()
    if key not in _FT_CACHE:
        found = None
        try:
            conv = json.loads(_http_get(f'https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?ids={urllib.parse.quote(norm)}&format=json&tool=heurion2', 20) or b'{}')
            pmcid = (conv.get('records') or [{}])[0].get('pmcid')
            if pmcid:
                meta = None
                for v in range(1, 6):
                    raw_m = _http_get(f'https://pmc-oa-opendata.s3.amazonaws.com/metadata/{pmcid}.{v}.json', 20)
                    if not raw_m or raw_m.lstrip().startswith(b'<'):
                        break
                    try:
                        meta = json.loads(raw_m)
                    except Exception:
                        break
                if meta and meta.get('is_pmc_openaccess'):
                    text = ''
                    if meta.get('xml_url'):
                        xml_path = meta['xml_url'].replace('s3://pmc-oa-opendata/', '').split('?')[0]
                        xml_raw = _http_get(f'https://pmc-oa-opendata.s3.amazonaws.com/{xml_path}', 35).decode('utf-8', 'ignore')
                        if '<article' in xml_raw:
                            text = extract_from_pmc_xml(xml_raw)
                    if len(text) <= 200 and meta.get('text_url'):
                        txt_path = meta['text_url'].replace('s3://pmc-oa-opendata/', '').split('?')[0]
                        text = _http_get(f'https://pmc-oa-opendata.s3.amazonaws.com/{txt_path}', 30).decode('utf-8', 'ignore')
                    if len(text) > 200:
                        found = {'source': 'pmc', 'url': f'https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/', 'license': meta.get('license_code'), 'text': text[:400000]}
                if not found:
                    epmc_xml = _http_get(f'https://www.ebi.ac.uk/europepmc/webservices/rest/{pmcid}/fullTextXML', 35).decode('utf-8', 'ignore')
                    if '<article' in epmc_xml:
                        text = extract_from_pmc_xml(epmc_xml)
                        if len(text) > 200:
                            found = {'source': 'europepmc', 'url': f'https://europepmc.org/article/PMC/{pmcid}', 'license': None, 'text': text[:400000]}
        except Exception:
            found = None
        _FT_CACHE[key] = found
    full = _FT_CACHE[key]
    if not full:
        return json.dumps({'error': 'no_open_fulltext', 'message': f'DOI {norm} 没有可用的开放获取全文', 'hint': '只能依据摘要；没有开放全文时如实说明，不要凭记忆补。'}, ensure_ascii=False), True
    passages = relevant_passages(full['text'], query, 4000, 6) if query else [full['text'][:3000]]
    return json.dumps({'source': full['source'], 'url': full['url'], 'license': full['license'], 'length': len(full['text']), 'passages': passages}, ensure_ascii=False), False


def doi_lookup(doi):
    norm = re.sub(r'^https?://(?:dx\.)?doi\.org/', '', doi.strip(), flags=re.I)
    if not norm:
        return json.dumps({'found': False, 'doi': norm}), False
    try:
        raw = _http_get(f'https://api.crossref.org/works/{urllib.parse.quote(norm)}', 20)
        d = json.loads(raw).get('message') or {}
        if not d.get('DOI'):
            return json.dumps({'found': False, 'doi': norm}), False
        authors = [f"{a.get('family', '')} {a.get('given', '')}".strip() for a in (d.get('author') or [])[:6]]
        yr = ((d.get('published-print') or d.get('published-online') or d.get('created') or {}).get('date-parts') or [[None]])[0][0]
        return json.dumps({
            'found': True, 'doi': d.get('DOI'), 'title': (d.get('title') or [''])[0],
            'journal': (d.get('container-title') or [''])[0], 'year': yr, 'authors': authors,
        }, ensure_ascii=False), False
    except Exception:
        return json.dumps({'found': False, 'doi': norm}), False


LIT_TOOLS = [
    {'name': 'literature_search', 'description': 'Search PubMed/Europe PMC. Returns up to 5 records with authors, title, journal, year, DOI, PMID and abstract.',
     'input_schema': {'type': 'object', 'properties': {'query': {'type': 'string'}}, 'required': ['query']}},
    {'name': 'fetch_abstract', 'description': 'Fetch the record and abstract of a paper by DOI or PMID.',
     'input_schema': {'type': 'object', 'properties': {'id': {'type': 'string', 'description': 'DOI or PMID'}}, 'required': ['id']}},
    {'name': 'oa_fulltext', 'description': '读一篇文献的开放获取全文（PMC 开放获取）。给 query 时只返回与之最相关的几段，不给时返回开头一段与全文长度。摘要里找不到需要的数字或细节时用；没有开放全文时如实说明，不要凭记忆补。',
     'input_schema': {'type': 'object', 'properties': {'doi': {'type': 'string'}, 'query': {'type': 'string', 'description': '要找的内容（论断原句或关键词）'}}, 'required': ['doi']}},
    {'name': 'doi_lookup', 'description': '按 DOI 查 Crossref 元数据，核实文献是否存在。',
     'input_schema': {'type': 'object', 'properties': {'doi': {'type': 'string'}}, 'required': ['doi']}},
]


def lit_tool(name, args):
    if name == 'literature_search':
        return epmc(args.get('query', '')), False
    if name == 'fetch_abstract':
        x = args.get('id', '').strip()
        return epmc(f'DOI:"{x}"' if x.startswith('10.') else f'EXT_ID:{x}', 1), False
    if name == 'oa_fulltext':
        return fetch_oa_fulltext(args.get('doi', ''), args.get('query', ''))
    if name == 'doi_lookup':
        return doi_lookup(args.get('doi', ''))
    return f'未知文献工具：{name}', True


BASH_TOOL = {'name': 'bash', 'description': 'Run a shell command in the working directory (macOS, bash). Python 3, unzip/zip, pandoc and the docx skill scripts under ./skill are available. No network.',
             'input_schema': {'type': 'object', 'properties': {'command': {'type': 'string'}}, 'required': ['command']}}


def task_prompt(t, fname, arm, doc_id=None):
    if arm == 'heurion':
        return f'我的论文稿已经在 Heurion 平台里（doc_id={doc_id}）。{t["instruction"]}\n\n直接在平台里修改，改完告诉我改了什么。'
    return f'工作目录里的 {fname} 是我的论文稿（Word）。{t["instruction"]}\n\n直接修改 {fname} 并保存（同名覆盖），改完告诉我改了什么。'


def run_task(arm, model, work, t, fname, max_turns, mcp=None, tools=None, lit=False, doc_id=None):
    if arm == 'skill':
        system = 'You are a helpful assistant that edits Word documents for a clinician. Use the docx skill below.\n\n' + open(os.path.join(work, 'skill', 'SKILL.md')).read() + \
                 '\n\nThe skill directory is ./skill (script paths in the skill are relative to it, e.g. python skill/scripts/merge_runs.py).'
        tools = [BASH_TOOL] + (LIT_TOOLS if lit else [])
    elif arm == 'heurion':
        system = 'You are a helpful assistant that edits a clinician\'s manuscript on the Heurion platform using the provided tools.\n\n' + (mcp.instructions or '')
    else:
        system = f'You are a helpful assistant that edits Word documents for a clinician using the provided Word tools. The document path is {os.path.join(work, fname)}.' + ('\n\n' + mcp.instructions if mcp.instructions else '')
        tools = tools + (LIT_TOOLS if lit else [])
    messages = [{'role': 'user', 'content': task_prompt(t, fname if arm == 'skill' else os.path.join(work, fname), arm, doc_id)}]
    usage = {'input_tokens': 0, 'output_tokens': 0}
    calls, t0, uses, turn = [], time.time(), [], 0
    for turn in range(max_turns):
        r = ask(model, system, messages, tools)
        for k in usage:
            usage[k] += r.get('usage', {}).get(k, 0)
        messages.append({'role': 'assistant', 'content': r['content']})
        uses = [c for c in r['content'] if c['type'] == 'tool_use']
        if not uses:
            break
        results = []
        for u in uses:
            if u['name'] in ('literature_search', 'fetch_abstract', 'oa_fulltext', 'doi_lookup') and arm != 'heurion':
                out, err = lit_tool(u['name'], u['input'])
            elif arm == 'skill':
                out, err = run_shell(work, u['input'].get('command', ''))
            else:
                try:
                    out, err = mcp.tool(u['name'], u['input'])
                except Exception as e:
                    out, err = f'工具出错：{e}', True
                out = out[:12000]
            calls.append(dict(tool=u['name'], input=u['input'] if arm != 'skill' else u['input'].get('command', '')[:2000], error=err, output=out[:1500]))
            results.append({'type': 'tool_result', 'tool_use_id': u['id'], 'content': out or '(空)', 'is_error': err})
        messages.append({'role': 'user', 'content': results})
    final = ''.join(c.get('text', '') for c in messages[-1]['content'] if isinstance(c, dict) and c.get('type') == 'text') if messages[-1]['role'] == 'assistant' else ''
    return dict(task=t['id'], turns=turn + 1, hit_limit=turn + 1 >= max_turns and bool(uses), tool_calls=calls, usage=usage, seconds=round(time.time() - t0, 1), final=final[:2000])


def run_case(arm, cid, model, max_turns, taskset='a', doctor=False):
    case = os.path.join(CORPUS_DIR, cid)
    # --doctor：模拟医生确认修订决定卡，结果另存 heurion-doc[-b]，不覆盖原来的结果
    arm_dir = arm + ('-doc' if doctor else '') + ('' if taskset == 'a' else '-' + taskset)
    out = run_out_dir(cid, arm_dir)
    work = os.path.join(out, 'work')
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(work)
    fname = 'manuscript.docx'
    shutil.copy(os.path.join(case, 'manuscript.docx'), os.path.join(work, fname))
    tasks_file = {'a': 'tasks.json', 'b': 'tasks_b.json', 'c': 'tasks_c.json'}[taskset]
    tasks = json.load(open(os.path.join(case, tasks_file)))
    lit = taskset in ('b', 'c')
    mcp, tools = None, None
    tools_of = lambda m: [{'name': x['name'], 'description': (x.get('description') or '')[:1000], 'input_schema': x.get('inputSchema') or {'type': 'object'}} for x in m.tools()]
    if arm == 'skill':
        shutil.copytree(SKILL_DIR, os.path.join(work, 'skill'))
        open(os.path.join(work, '.sandbox.sb'), 'w').write(sandbox_profile(os.path.realpath(work)))
    elif arm != 'heurion':
        # HOME 指到工作目录：docx-mcp-server 启动时会往 ~/.claude/skills 自动安装技能，不能写进用户的配置
        mcp = MCP(SERVERS[arm], cwd=work, env={'HOME': os.path.realpath(work)})
        tools = tools_of(mcp)
    db = os.path.join(os.path.realpath(work), 'heurion.db')
    log = []
    try:
        for t in tasks:
            try:
                if arm == 'heurion':  # 每个任务一个新会话（观察记录按会话），文档在同一个数据库里
                    # 用户消息（任务指令）经环境变量交给桥接程序记入观察记录，与平台回合记用户消息一致
                    mcp = MCP(['node_modules/.bin/tsx', BRIDGE, 'serve', db, os.path.join(work, fname), f'{cid}-{taskset}-{t["id"]}'], cwd=PLATFORM,
                              env={'BENCH_USER_MESSAGE': task_prompt(t, fname, arm, '')})
                    tools = tools_of(mcp)
                    doc_id = open(db + '.docid').read().strip()
                    log.append(run_task(arm, model, work, t, fname, max_turns, mcp, tools, lit, doc_id))
                    mcp.close()
                    mcp = None
                    if doctor:
                        r = subprocess.run(['node_modules/.bin/tsx', BRIDGE, 'doctor', db], cwd=PLATFORM, capture_output=True, text=True, timeout=300)
                        try:
                            log[-1]['doctor'] = json.loads(r.stdout.strip().splitlines()[-1])
                        except Exception:
                            log[-1]['doctor_error'] = (r.stderr or r.stdout)[-500:]
                else:
                    log.append(run_task(arm, model, work, t, fname, max_turns, mcp, tools, lit))
            except Exception as e:
                log.append(dict(task=t['id'], error=str(e)[:500]))
    finally:
        if mcp:
            mcp.close()
    res_path = os.path.join(out, 'result.docx')
    if arm == 'heurion':
        subprocess.run(['node_modules/.bin/tsx', BRIDGE, 'export', db, res_path], cwd=PLATFORM, capture_output=True, timeout=300)
    elif os.path.exists(os.path.join(work, fname)):
        shutil.copy(os.path.join(work, fname), res_path)
    try:
        if not os.path.exists(res_path):
            raise FileNotFoundError('改后的稿件不存在（智能体删除或改名了文件）')
        sc = score.score(case, res_path, tasks_file)
    except Exception as e:  # 文件被改坏、打不开、被删除也是结果
        sc = dict(id=cid, broken=str(e)[:300])
    if doctor and 'human_edits' in sc:
        score.apply_doctor(sc, log)
    json.dump(dict(arm=arm, model=model, log=log), open(os.path.join(out, 'log.json'), 'w'), ensure_ascii=False, indent=1)
    json.dump(sc, open(os.path.join(out, 'score.json'), 'w'), ensure_ascii=False, indent=1)
    if USE_OUT:
        shutil.rmtree(os.path.join(work, 'skill'), ignore_errors=True)
    else:
        shutil.rmtree(work, ignore_errors=True)
    errs = [f"{l['task']}:{l['error'][:80]}" for l in log if l.get('error')]
    print(cid, arm + ('-doc' if doctor else ''), taskset, 'broken' if 'broken' in sc else f"edits {sc['human_edits_kept']} comments {sc['comments_kept']} flat {sc['citation_fields']['flattened_to_text']} "
          f"dropped {sc['citation_fields']['dropped']} collateral {sc['collateral']['changed']} tasks {sc['tasks_done']}",
          'out_tok', sum(l.get('usage', {}).get('output_tokens', 0) for l in log),
          ('ERRORS ' + '; '.join(errs) if errs else ''), flush=True)


if __name__ == '__main__':
    arm = sys.argv[1]
    assert arm in ('skill', 'gongrzhe', 'ronin', 'heurion')
    if not os.environ.get('DEEPSEEK_API_KEY'):
        raise SystemExit('请先设置环境变量 DEEPSEEK_API_KEY')
    if arm == 'skill':
        assert SKILL_DIR and os.path.exists(os.path.join(SKILL_DIR, 'SKILL.md')), '设置 DOCX_SKILL_DIR 指向 docx 技能目录'
    if arm in SERVERS and not os.path.exists(SERVERS[arm][0]):
        pkg = 'docx-mcp-server==0.7.4 "mcp<2"' if arm == 'ronin' else 'office-word-mcp-server==1.1.11'
        raise SystemExit(
            f'未找到 {arm} MCP 可执行文件：{SERVERS[arm][0]}\n'
            f'请先安装虚拟环境（或通过 BENCH_ENV 指定已有 env 目录）：\n'
            f'  python3 -m venv "{os.path.join(ENV, arm)}" && "{os.path.join(ENV, arm, "bin", "pip")}" install {pkg}'
        )
    argv = sys.argv[2:]
    opt = lambda k, d: argv[argv.index(k) + 1] if k in argv else d
    model, workers, max_turns, taskset = opt('--model', 'deepseek-flash'), int(opt('--workers', '4')), int(opt('--max-turns', '30')), opt('--taskset', 'a')
    ids = [a for a in argv if re.fullmatch(r'[QP]\d\d', a)] or sorted(d for d in os.listdir(CORPUS_DIR) if re.fullmatch(r'[QP]\d\d', d))

    def safe(c):
        try:
            run_case(arm, c, model, max_turns, taskset, '--doctor' in argv)
        except Exception as e:  # 一篇出错不影响其他篇
            print(c, arm, 'ERROR', str(e)[:200], flush=True)
    with ThreadPoolExecutor(workers) as ex:
        list(ex.map(safe, ids))
