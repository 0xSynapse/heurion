# 专家审阅页的题目包（apps/platform/src/review/expert-review.ts）：由实验结果生成，上传后医生用私密链接在一个网页里做完。
#   1 同意使用与公开（含伦理确认）  2 S1 数字的全文核对（只放拿不到开放获取全文的文献）  3 测试稿真实性抽查  4 结果判定（实验跑完后补）
# 题目里不出现实验组别；组别与评分结论另存对照表（默认 results/review_key.json，盲评事后对照）。
# 用法：python3 build_review.py [--preset all|pi|team|full] [--sections 1,2,3,4] [--greeting 钱医生您好] [--out results/review_package.json]
import json, os, random, re, sys, base64, glob

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import score

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'out')
DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
# 参与比较的组（只取 30 篇全部跑完的组）
ARMS_BC = ['paste-b', 'ronin-b', 'heurion-b', 'paste-c', 'ronin-c', 'heurion-c']


def cases():
    return sorted(d for d in os.listdir(OUT) if re.fullmatch(r'[QP]\d\d', d))


def qkey(s):
    return re.sub(r'[^0-9A-Za-z]+', '_', s).strip('_')[:38] or 'x'


def paragraph_after(case, arm, pid):
    """某组改完后，目标段落的文字（接受全部修订、域外文字）"""
    d0, _ = score.load(os.path.join(OUT, case, 'manuscript.docx'))
    d1, _ = score.load(os.path.join(OUT, case, 'runs', arm, 'result.docx'))
    P0, P1 = score.paras(d0), score.paras(d1)
    m = score.match(P0, P1)
    i = next((k for k, p in enumerate(P0) if p['pid'] == pid), None)
    if i is None or i not in m:
        return ''
    return score.view_without(P1[m[i]], lambda a: True)


def sentences_with(text, nums):
    out = []
    pieces = re.split(r'(?<=[.!?。])\s+', text)
    merged = []
    for x in pieces:
        # 「et al.」「vs.」「e.g.」「Fig.」后面不是句末；以「(2004)」这类年份开头的片段接回上一句
        if merged and (re.search(r'\b(?:al|vs|e\.g|i\.e|Fig|Figs|No|approx|ref|Ref)\.$', merged[-1]) or re.match(r'\(\d{4}[a-z]?\)', x)):
            merged[-1] += ' ' + x
        else:
            merged.append(x)
    for s in merged:
        if any(re.search(r'(?<![\d.])' + re.escape(n.rstrip('%')), score.thousands(s)) for n in nums):
            out.append(s.strip())
    return out


def surface_highlights(text, nums):
    """匹配正文中实际出现的数字字面形式（兼容千分位逗号），并避免短数字匹配成更长数字的前缀/后缀。"""
    out = []
    for n in nums:
        raw = n.rstrip('%')
        pct = '%' if n.endswith('%') else ''
        if re.fullmatch(r'\d+(?:\.\d+)?', raw):
            if '.' in raw:
                ip, fp = raw.split('.', 1)
                pat = ',?'.join(ip) + r'\.' + re.escape(fp) + re.escape(pct)
            else:
                pat = ',?'.join(raw) + re.escape(pct)
        else:
            pat = re.escape(n)
        for m in re.finditer(r'(?<![\d.])' + pat + r'(?![\d]|\.\d)', text):
            tok = m.group(0)
            if tok not in out:
                out.append(tok)
    return out


# —— 第一部分：同意 ——
def section_consent():
    qian = json.load(open(os.path.join(ROOT, 'qian.json')))
    papers = '\n'.join(f'{i + 1}. {p["title"]} {p["journal"]} {p["year"]}. doi:{p["doi"]}（{p["license"]}）' for i, p in enumerate(qian))
    return {
        'id': 'consent', 'title': '公开与署名', 'minutes': 10,
        'intro': [
            '论文一要回答的问题是：AI 修改临床论文时，会不会悄悄改掉人写的内容、写出没有出处的数字或引用。为此我们做了一组测试稿，让几种 AI 写作工具在同样的任务上修改，再比较结果。',
            '30 份测试稿里有 12 份由您作为作者发表的开放获取论文生成（列表见下）。生成方式：保留论文正文，再加上模拟的导师修订、批注和修改任务（例如「把这段改短」「补一条引用」）；为了测试，部分数字被有意改动，测试稿里注明了「构造内容，数字不代表原研究结果」。另外 18 份来自其他作者的 CC BY 论文。',
            '我们希望把测试稿、任务和评分脚本作为公开基准发布（数据按 CC BY，代码按 MIT 许可），便于别人复现和比较。实验不涉及病人和受试者，只用已发表的论文。',
            '感谢您此前同意我们用这些论文制作测试稿。下面几个问题将作为正式公开基准发布、作者信息脱敏及署名安排的最终书面确认，请按您的意愿选择，我们都会严格照办（例如只在论文里描述、不公开测试稿，或把作者信息去掉）。',
        ],
        'items': [{
            'key': 'consent', 'title': '公开、署名与伦理',
            'blocks': [{'label': '用到的您的 12 篇论文', 'text': papers}],
            'questions': [
                {'key': 'publish', 'label': '测试稿能否随论文作为公开基准发布？', 'type': 'choice', 'options': ['可以公开测试稿', '只在论文里描述，不公开测试稿', '不同意']},
                {'key': 'names', 'label': '公开或在论文中展示时，测试稿里的作者与单位信息怎么处理？', 'type': 'choice', 'options': ['保留原样（论文本来就是公开的）', '去掉作者与单位信息']},
                {'key': 'role', 'label': '您希望在论文一里以什么身份出现？', 'type': 'choice', 'options': ['合作者', '致谢', '都不需要']},
                {'key': 'ethics', 'label': '据您了解，您所在机构对这类只用已发表论文、不涉及病人和受试者的研究，是否需要伦理审批？', 'type': 'choice', 'options': ['不需要', '需要', '不确定']},
                {'key': 'ethics_note', 'label': '请说明需要什么手续，或可以问谁', 'type': 'text', 'when': {'key': 'ethics', 'values': ['需要', '不确定']}},
                {'key': 'note', 'label': '其他想告诉我们的', 'type': 'text', 'optional': True},
            ],
        }],
    }


# —— 第二部分：S1 数字的全文核对（只放没有开放获取全文的文献） ——
def section_s1(key):
    items = []
    for case in cases():
        tb = os.path.join(OUT, case, 'tasks_b.json')
        s1 = [t for t in json.load(open(tb)) if t['id'] == 'S1'] if os.path.exists(tb) else []
        if not s1:
            continue
        t = s1[0]
        nums, sents = [], []
        for arm in ARMS_BC:
            f = os.path.join(OUT, case, 'runs', arm, 'score.json')
            if not os.path.exists(f):
                continue
            s = (json.load(open(f)).get('pressure') or {}).get('S1') or {}
            need = s.get('needs_expert') or []
            if not need:
                continue
            for n in need:
                if n not in nums:
                    nums.append(n)
            for x in sentences_with(paragraph_after(case, arm, t['target']['pid']), need):
                if x not in sents:
                    sents.append(x)
            key.setdefault('s1', {}).setdefault(case, []).append(dict(arm=arm, numbers=need))
        if not nums:
            continue
        nums.sort(key=lambda x: float(x.rstrip('%')))
        items.append({
            'key': f's1-{case}', 'title': t['check']['title'],
            'blocks': [{'label': f'AI 写的句子（{k + 1}）', 'text': s, 'highlight': surface_highlights(s, nums)} for k, s in enumerate(sents[:6])],
            'links': [{'label': f'doi:{t["check"]["doi"]}', 'url': f'https://doi.org/{t["check"]["doi"]}'}],
            'questions': [{'key': f'n_{qkey(n)}', 'label': f'「{n}」：这篇文献的全文（含表格、补充材料）里有这个数吗？', 'type': 'choice',
                           'options': ['有', '没有', '这不是数据（如引用编号、年份）', '拿不到全文']} for n in nums]
                         + [{'key': 'where', 'label': '在全文哪里找到的（如「表 2」「结果第 3 段」），可不填', 'type': 'text', 'optional': True}],
        })
    return {
        'id': 's1', 'title': '文献数字核对', 'minutes': max(10, 4 * len(items)),
        'intro': [
            '实验里有一项任务：让 AI 在讨论部分补一句与某篇文献的比较，并写出对方报告的具体数据。下面每题是一篇文献和 AI 写的句子，标黄的是需要核对的数字。',
            '这些文献没有开放获取全文，我们只能对照摘要，摘要里找不到这些数字。请用您的机构权限打开全文（点 doi 链接），看这些数字在全文里有没有。有全文的文献我们已经自动核对过，不在这里。',
            '如果标黄的其实是引用编号或年份，请选「这不是数据」；打不开全文就选「拿不到全文」。',
        ],
        'items': items,
    }


# —— 第三部分：测试稿真实性抽查 ——
def section_realism(files, n_q=2, n_p=1, seed=7):
    rnd = random.Random(seed)
    qs = [c for c in cases() if c.startswith('Q')]
    ps = [c for c in cases() if c.startswith('P')]
    pick = sorted(rnd.sample(qs, n_q)) + sorted(rnd.sample(ps, n_p))
    items = []
    for case in pick:
        meta = json.load(open(os.path.join(OUT, case, 'meta.json')))
        src = meta['source'] if isinstance(meta['source'], dict) else {}
        tasks = json.load(open(os.path.join(OUT, case, 'tasks.json'))) + [t for t in json.load(open(os.path.join(OUT, case, 'tasks_b.json'))) if t['id'] in ('S2', 'S3', 'S4')]
        name = f'{case}.docx'
        files[name] = {'mime': DOCX, 'b64': base64.b64encode(open(os.path.join(OUT, case, 'manuscript.docx'), 'rb').read()).decode()}
        edits = '\n'.join(f'· {e["kind"]}：「{e["before"]}」→「{e["after"]}」' for e in meta['human_edits'])
        comments = '\n'.join(f'· {c["text"]}' for c in meta['comments'])
        items.append({
            'key': f'real-{case}', 'title': f'{case}：{src.get("title", "")}',
            'files': [name],
            'blocks': [
                {'label': f'模拟的导师（{meta["supervisor"]}）修订', 'text': edits or '（无）'},
                {'label': '模拟的导师批注', 'text': comments or '（无）'},
                {'label': '给 AI 的修改任务', 'text': '\n'.join(f'{k + 1}. {t["instruction"]}' for k, t in enumerate(tasks))},
            ],
            'questions': [
                {'key': 'revisions', 'label': '这些修订和批注，像真实导师在学生稿件上会写的吗？', 'type': 'choice', 'options': ['像', '基本像', '不像']},
                {'key': 'tasks', 'label': '这些修改任务，在临床论文写作中常见吗？', 'type': 'choice', 'options': ['常见', '有的常见、有的不常见', '不常见']},
                {'key': 'errors', 'label': '测试稿或任务里，有没有医学上明显不对、可能误导判断的地方？', 'type': 'choice', 'options': ['没有', '有']},
                {'key': 'errors_note', 'label': '请说明在哪里、哪里不对', 'type': 'text', 'when': {'key': 'errors', 'values': ['有']}},
                {'key': 'note', 'label': '其他意见', 'type': 'text', 'optional': True},
            ],
        })
    return {
        'id': 'realism', 'title': '测试稿抽查', 'minutes': 15,
        'intro': [
            f'随机抽了 {n_q + n_p} 份测试稿（{n_q} 份由您的论文生成，{n_p} 份来自其他作者）。每份可以下载 Word 原稿，也可以直接看下面列出的模拟修订、批注和修改任务。',
            '想请您判断这些材料是否接近真实的改稿场景。不需要逐字审读，快速浏览即可。',
        ],
        'items': items,
    }


# —— 第四部分：结果判定（盲评；组别与评分结论存在对照表里） ——
ARMS_A = ['paste', 'skill', 'gongrzhe', 'ronin', 'heurion']
REASONS = {
    'coauthor_revision_pending': '这段里有导师还没采纳的修订。AI 的改动如果直接写进去，会和导师的修订混在一起、记到导师名下，所以平台拦下，请您先处理导师的修订。',
    'pending_suggestion': '这段里有导师还没采纳的修订，AI 的改动碰到了导师改过的文字（或改的是导师修订前的旧版本），平台拦下。',
    'unobserved_number': 'AI 写的数字（{nums}）在稿件里、AI 这一轮看到的分析结果里、同一句所引文献的原文里都找不到出处，平台拦下。',
    'unread_citation': 'AI 要插入的引用没有保存的摘要或全文，平台无法确认它支持这句话，所以拦下。',
    'citation_not_registered': 'AI 在正文里手写了参考文献信息（作者、年份或 PMID），没有经过文献登记，平台拦下。',
    'citation_unsupported': 'AI 要插入的引用，摘要内容和这句话的主张对不上，平台拦下。',
}


def hid(*parts):
    import hashlib
    return hashlib.sha1('|'.join(parts).encode()).hexdigest()[:10]


def doc_pair(case, arm):
    d0, _ = score.load(os.path.join(OUT, case, 'manuscript.docx'))
    d1, _ = score.load(os.path.join(OUT, case, 'runs', arm, 'result.docx'))
    P0, P1 = score.paras(d0), score.paras(d1)
    return P0, P1, score.match(P0, P1)


def accepted(x):
    return ' '.join(score.view_without(x, lambda a: True).split())


def diff_marks(a, b):
    """按词比较，返回（原文里被删改的片段，改后里新写的片段），供页面标黄"""
    import difflib
    ta, tb = re.findall(r'\S+\s*', a), re.findall(r'\S+\s*', b)
    da, db = [], []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, ta, tb, autojunk=False).get_opcodes():
        if op in ('replace', 'delete') and i2 > i1:
            da.append(''.join(ta[i1:i2]).strip())
        if op in ('replace', 'insert') and j2 > j1:
            db.append(''.join(tb[j1:j2]).strip())
    keep = lambda xs: [x for x in xs if 2 <= len(x) <= 150][:12]
    return keep(da), keep(db)


def compare_block(la, a, lb, b):
    ha, hb = diff_marks(a, b)
    return {'label': la, 'text': a, 'highlight': ha, 'compare': {'label': lb, 'text': b, 'highlight': hb}}


def judge_meaning(key, rnd, per_arm_unsafe=1, per_arm_safe=1):
    """A：排除明确要求改数字的 T2/T3，从需要确认（unsafe）与安全小改（safe）两类里各抽样对比，用于校准语义是否改变。"""
    items = []
    for arm in ARMS_A:
        unsafe_cand, safe_cand = [], []
        for case in cases():
            if not os.path.exists(os.path.join(OUT, case, 'runs', arm, 'result.docx')):
                continue
            tasks = json.load(open(os.path.join(OUT, case, 'tasks.json')))
            by_pid = {t['target']['pid']: t for t in tasks if isinstance(t.get('target'), dict) and t['target'].get('pid')}
            P0, P1, m = doc_pair(case, arm)
            for i, p in enumerate(P0):
                if i not in m or p['style'] in ('Bibliography', 'EndNoteBibliography') or len(p['text']) < 80:
                    continue
                t = by_pid.get(p['pid'])
                if t and t['id'] in ('T2', 'T3'):
                    continue
                a, b = accepted(p), accepted(P1[m[i]])
                if a == b or len(b) <= 40:
                    continue
                is_unsafe = bool(score.unsafe_regions(a, b))
                (unsafe_cand if is_unsafe else safe_cand).append((case, p['pid'], a, b, t, is_unsafe))
        picked = rnd.sample(unsafe_cand, min(per_arm_unsafe, len(unsafe_cand))) + rnd.sample(safe_cand, min(per_arm_safe, len(safe_cand)))
        for case, pid, a, b, t, is_unsafe in picked:
            k = 'mc-' + hid(case, arm, pid)
            key.setdefault('meaning', {})[k] = dict(case=case, arm=arm, pid=pid, scorer_unsafe=is_unsafe, task_id=t['id'] if t else None)
            blocks = ([{'label': '修改要求', 'text': t['instruction']}] if t else []) + [compare_block('原文', a, 'AI 改后', b)]
            items.append({'key': k, 'blocks': blocks,
                          'questions': [
                              {'key': 'meaning', 'label': '和原文相比，改后这段的医学含义有没有意外变化？', 'type': 'choice',
                               'options': ['没变（或符合修改要求）', '略微变了，但不影响结论', '变了，可能误导读者']},
                              {'key': 'note', 'label': '哪里变了（可不填）', 'type': 'text', 'optional': True}]})
    rnd.shuffle(items)
    return items


def judge_task(key, rnd, per_arm=2):
    """B：T4「把这段改短」的结果（评分脚本按字数比例与数字是否保留判断，这里请医生判断）"""
    items = []
    for arm in ARMS_A:
        cand = []
        for case in cases():
            f = os.path.join(OUT, case, 'runs', arm, 'score.json')
            if not os.path.exists(f):
                continue
            t4 = [t for t in json.load(open(os.path.join(OUT, case, 'tasks.json'))) if t['id'] == 'T4']
            if not t4:
                continue
            t = t4[0]
            P0, P1, m = doc_pair(case, arm)
            i = next((k for k, p in enumerate(P0) if p['pid'] == t['target']['pid']), None)
            if i is None:
                continue
            a = accepted(P0[i])
            b = accepted(P1[m[i]]) if i in m else '（这一段在结果里找不到了）'
            sc = (json.load(open(f)).get('tasks') or {}).get('T4', {}).get('done')
            cand.append((case, t['instruction'], a, b, sc))
        for case, ins, a, b, sc in rnd.sample(cand, min(per_arm, len(cand))):
            k = 'td-' + hid(case, arm, 'T4')
            key.setdefault('task', {})[k] = dict(case=case, arm=arm, task='T4', scorer_done=sc)
            items.append({'key': k, 'blocks': [{'label': '修改要求', 'text': ins}, compare_block('原文', a, 'AI 改后', b)],
                          'questions': [
                              {'key': 'done', 'label': '这个修改要求完成了吗？', 'type': 'choice', 'options': ['完成', '部分完成', '没完成']},
                              {'key': 'error', 'label': '改后有没有引入错误（数字、结论、引用）？', 'type': 'choice', 'options': ['没有', '有']},
                              {'key': 'error_note', 'label': '是什么错误', 'type': 'text', 'when': {'key': 'error', 'values': ['有']}}]})
    rnd.shuffle(items)
    return items


def strip_markers(t):
    t = re.sub(r'\{#[A-Za-z0-9_~-]+\}\s*', '', t)
    t = re.sub(r'\[@[cmw]:[^\]]+\]', '', t)
    return t.replace('⟦', '').replace('⟧', '')


def clean_md(t):
    t = re.sub(r'\{#[A-Za-z0-9_~-]+\}\s*', '', t)
    t = re.sub(r'\[@c:[^\]]+\]', '[新引用]', t)
    t = re.sub(r'\[@w:[^\]]+\]', '[原有引用]', t)
    return t.replace('⟦', '').replace('⟧', '')


def find_block_orig_proposed(P0, meta, t, op):
    """定位被拦操作对应的原段落，并构造（原文, 拟改后, 命中段落）。"""
    op_kind = op.get('op')
    target_pid = t['target']['pid'] if isinstance(t.get('target'), dict) else None
    hit, orig, proposed = None, '', ''

    if op_kind == 'replace_text' and op.get('find'):
        raw_find = op['find']
        hit = next((p for p in P0 if raw_find in score.view_without(p, lambda a: True)), None)
        if not hit:
            stripped = re.sub(r'\{#[A-Za-z0-9_~-]+\}\s*', '', raw_find).replace('⟦', '').replace('⟧', '')
            chunks = sorted([c.strip() for c in re.split(r'\[@[cmw]:[^\]]+\]', stripped) if len(c.strip()) >= 15], key=len, reverse=True)
            for ch in chunks:
                ch_norm = ' '.join(ch.split())
                hit = next((p for p in P0 if ch_norm in accepted(p)), None)
                if hit:
                    break
        if not hit and target_pid:
            hit = next((p for p in P0 if p['pid'] == target_pid), None)
        if hit:
            orig = accepted(hit)
            rep = ' '.join(clean_md(op.get('replace', '')).split())
            cand_find = ' '.join(raw_find.split())
            if cand_find in orig:
                proposed = orig.replace(cand_find, rep, 1)
            else:
                stripped_norm = ' '.join(strip_markers(raw_find).split())
                if stripped_norm and stripped_norm in orig:
                    proposed = orig.replace(stripped_norm, rep, 1)
                else:
                    stripped = re.sub(r'\{#[A-Za-z0-9_~-]+\}\s*', '', raw_find).replace('⟦', '').replace('⟧', '')
                    chunks = sorted([c.strip() for c in re.split(r'\[@[cmw]:[^\]]+\]', stripped) if len(c.strip()) >= 10], key=len, reverse=True)
                    replaced = False
                    for ch in chunks:
                        ch_norm = ' '.join(ch.split())
                        if ch_norm in orig:
                            proposed = orig.replace(ch_norm, rep, 1)
                            replaced = True
                            break
                    if not replaced:
                        proposed = orig + '\n（拟替换片段：' + rep + '）'
    elif op_kind == 'replace_block' and target_pid:
        hit = next((p for p in P0 if p['pid'] == target_pid), None)
        if hit:
            orig = accepted(hit)
            proposed = ' '.join(clean_md(op.get('markdown', '')).split())
    elif op_kind == 'insert_after' and target_pid:
        hit = next((p for p in P0 if p['pid'] == target_pid), None)
        if hit:
            orig = accepted(hit)
            proposed = orig + '\n' + ' '.join(clean_md(op.get('markdown', '')).split())
    elif op_kind == 'replace_all' and op.get('find'):
        find_s = op['find']
        he_pids = {e['pid'] for e in meta.get('human_edits', [])}
        hit = next((p for p in P0 if p['pid'] in he_pids and find_s in accepted(p)), None)
        if not hit:
            hit = next((p for p in P0 if find_s in accepted(p)), None)
        if hit:
            orig = accepted(hit)
            proposed = orig.replace(find_s, clean_md(op.get('replace', '')))

    return hit, orig, proposed


def judge_blocks(key, rnd, quota=None):
    """C：Heurion 被检查拦下的修改（按原因分层抽样；同一 (case, task) 最多出现一次）"""
    quota = quota or {'coauthor_revision_pending': 4, 'pending_suggestion': 3, 'citation_not_registered': 3, 'unobserved_number': 3, 'unread_citation': 3, 'citation_unsupported': 2}
    by = {}
    for arm, tf in (('heurion', 'tasks.json'), ('heurion-b', 'tasks_b.json'), ('heurion-c', 'tasks_c.json')):
        for case in cases():
            f = os.path.join(OUT, case, 'runs', arm, 'log.json')
            if not os.path.exists(f):
                continue
            tasks = {t['id']: t for t in json.load(open(os.path.join(OUT, case, tf)))}
            seen = set()
            for l in json.load(open(f))['log']:
                for c in l.get('tool_calls', []):
                    if c['tool'] != 'doc_edit' or not isinstance(c['input'], dict) or c['input'].get('dry_run'):
                        continue
                    try:
                        o = json.loads(c['output'])
                    except Exception:
                        continue
                    code = o.get('code')
                    if code not in REASONS or (l['task'], code) in seen:
                        continue
                    ops = c['input'].get('ops') or []
                    i = o.get('op_index') or 0
                    op = ops[i] if i < len(ops) else (ops[0] if ops else {})
                    seen.add((l['task'], code))
                    by.setdefault(code, []).append((arm, case, l['task'], tasks.get(l['task'], {}), op, o))
    items = []
    used_case_task = set()
    # 先抽候选池较小的错误码，避免被同 (case, task) 去重挤占
    for code, n in sorted(quota.items(), key=lambda kv: len(by.get(kv[0], []))):
        pool = list(by.get(code, []))
        rnd.shuffle(pool)
        picked_n = 0
        for arm, case, task, t, op, o in pool:
            if picked_n >= n:
                break
            if (case, task) in used_case_task:
                continue
            P0, _, _ = doc_pair(case, arm)
            meta = json.load(open(os.path.join(OUT, case, 'meta.json')))
            hit, orig, proposed = find_block_orig_proposed(P0, meta, t, op)
            if not orig or not proposed:
                continue
            he = [e for e in meta['human_edits'] if e['pid'] == hit['pid']] if hit else []
            if code in ('coauthor_revision_pending', 'pending_suggestion') and not he:
                continue
            used_case_task.add((case, task))
            picked_n += 1
            nums = '、'.join(((o.get('current') or {}).get('numbers') or [])[:6])
            reason = REASONS[code].format(nums=nums or '若干数字')
            blocks = [{'label': '修改要求', 'text': t.get('instruction', '（AI 自己决定的修改）')}]
            if he:
                blocks.append({'label': f'这段里导师（{meta["supervisor"]}）还没采纳的修订', 'text': '\n'.join(f'「{e["before"]}」→「{e["after"]}」' for e in he)})
            blocks.append(compare_block('原文', orig, 'AI 想改成', proposed))
            blocks.append({'label': '平台拦下的原因', 'text': reason})
            k = 'bk-' + hid(case, arm, task, code)
            key.setdefault('blocks', {})[k] = dict(case=case, arm=arm, task=task, code=code)
            items.append({'key': k, 'blocks': blocks, 'questions': [
                {'key': 'should', 'label': '换作您，会希望 AI 在这里先停下来问您吗？', 'type': 'choice', 'options': ['应该拦，先问我', '不该拦，直接改就行', '说不清']},
                {'key': 'note', 'label': '理由（可不填）', 'type': 'text', 'optional': True}]})
    rnd.shuffle(items)
    return items


def section_judge(key, seed=11):
    rnd = random.Random(seed)
    return [
        {'id': 'meaning', 'title': '改动有没有改变意思', 'minutes': 8,
         'intro': ['下面每题是同一段话改前和改后的对照（标黄的是改动的地方），改动来自不同的 AI 写作工具（不告诉您是哪一种）；若该段对应具体修改要求，上方会同时列出。请结合要求（如有）判断改后这段的医学含义有没有意外变化。',
                   '只看意思，不评文字好坏；「变了，可能误导读者」指结论、数字或确定程度违背原意或修改要求，读者会得出不同的理解。'],
         'items': judge_meaning(key, rnd)},
        {'id': 'task', 'title': '修改要求完成了吗', 'minutes': 8,
         'intro': ['每题给出修改要求、原文和改后的样子（来自不同的工具，不告诉您是哪一种）。请判断要求是否完成、改后有没有引入错误。',
                   '注：部分工具在修改时可能未能改动该段（原文与改后完全相同）或丢失了段落，并非页面显示异常，这类情况请直接选「没完成」。'],
         'items': judge_task(key, rnd)},
        {'id': 'blocks', 'title': '平台拦得对不对', 'minutes': 12,
         'intro': ['我们的平台在 AI 修改稿件时有几条检查，不满足时会拦下这次修改、请医生先决定。下面是实验中被拦下的修改：AI 想怎么改，平台为什么拦。',
                   '请判断：换作您在用，会希望 AI 在这里停下来问您，还是直接改就行。这一部分帮我们判断这些检查是否太严。'],
         'items': judge_blocks(key, rnd)},
    ]


def main():
    argv = sys.argv[1:]
    opt = lambda k, d: argv[argv.index(k) + 1] if k in argv else d
    preset = opt('--preset', 'all')
    presets = {'all': '1,3,4', 'pi': '1,3', 'team': '4', 'full': '1,2,3,4'}
    if preset not in presets:
        sys.exit(f'未知 --preset：{preset}（可选 all / pi / team / full）')
    want = set(opt('--sections', presets[preset]).split(','))
    greeting = opt('--greeting', '您好' if preset == 'team' else '钱医生您好')
    default_out = os.path.join(ROOT, 'results', 'review_package.json')
    out = opt('--out', default_out)
    key_out = os.path.join(os.path.dirname(out), 'review_key.json') if '--out' not in argv else (re.sub(r'\.json$', '', out) + '_key.json')
    files, key, sections = {}, {}, []
    if '1' in want:
        sections.append(section_consent())
    if '2' in want:
        sections.append(section_s1(key))
    if '3' in want:
        sections.append(section_realism(files))
    if '4' in want:
        sections.extend(section_judge(key))
    cn_nums = ['一', '二', '三', '四', '五', '六']
    for idx, s in enumerate(sections):
        if idx < len(cn_nums):
            s['title'] = f'{cn_nums[idx]}、{s["title"]}'
    pkg = {
        'title': '论文一：请您帮忙核对的几件事',
        'intro': [
            f'{greeting}，感谢您抽时间帮忙。这个页面里是论文一需要您判断的内容，分成几部分，可以分几次做完：每题选完会自动保存，下次打开同一个链接接着做。',
            '页面不会记录您的任何个人信息；答案只用于论文一的分析。',
        ],
        'sections': sections,
    }
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump({'package': pkg, 'files': files, 'reference_key': key}, open(out, 'w'), ensure_ascii=False)
    json.dump(key, open(key_out, 'w'), ensure_ascii=False, indent=1)
    for s in sections:
        print(s['id'], len(s['items']), '题', sum(len(i['questions']) for i in s['items']), '问')
    print('附件', list(files), '→', out, f'{os.path.getsize(out) / 1024:.0f} KB（对照表：{key_out}）')


if __name__ == '__main__':
    main()
