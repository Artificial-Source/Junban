"""Rust source-level inventory. Keep offsets into the original text; do not expand macros."""
import bisect
import re
from pathlib import PurePosixPath


LITERAL = re.compile(r'''//[^\n]*|/\*|\b(?:br|cr|r)(?P<h>\#*)"[\s\S]*?"(?P=h)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[\da-fA-F_]+\}|x[\da-fA-F]{2}|.)|[^'\\\n])' ''', re.X)


def mask(source):
    parts, pos = [], 0
    while match := LITERAL.search(source, pos):
        end = match.end()
        if match[0] == '/*':
            depth = 1
            for nested in COMMENT.finditer(source, end):
                depth += 1 if nested[0] == '/*' else -1
                if not depth:
                    end = nested.end()
                    break
            else:
                raise ValueError('unterminated block comment')
        parts.extend((source[pos:match.start()], re.sub(r'[^\n]+', lambda m: ' ' * len(m[0]), source[match.start():end])))
        pos = end
    return ''.join((*parts, source[pos:]))


COMMENT = re.compile(r'/\*|\*/')
DELIM = re.compile(r'[(){}\[\]]')
ITEM = re.compile(r'\b(fn|trait|mod|impl)\s+(?:r#)?([A-Za-z_]\w*)|\b(impl)\s*<')
PUBLIC = re.compile(r'\bpub\s*(?:\(\s*(?P<restricted>crate|super|self|in\s+[^)]+)\s*\)\s*)?(?:(?:async|unsafe|default|extern|const(?=\s+fn\b))\s+)*(?:(?P<kind>fn|struct|enum|trait|mod|use|type|const|static|union|macro)\s+(?P<name>\w+)|(?P<field>\w+)\s*:(?!:))')
SITE = re.compile(r'\bunsafe\b|\ballow\s*(?=\()|\b(?:panic|unreachable|unimplemented|todo|(?:debug_)?assert(?:_eq|_ne)?)(?=\s*!)|\.\s*(?:unwrap(?:_err)?|expect(?:_err)?)(?=\s*\()')
QUAL = re.compile(r'(?:(?:pub(?:\([^()]*\))?|async|unsafe|const|default|extern)\s+)*\Z')
TEST = re.compile(r'#\s*\[\s*(?:\w+::)*test\s*[\](]')
# Positive atom or direct conjunct: any(test, ...) and not(test) can ship.
CFG_TEST = re.compile(r'#\s*\[\s*cfg\s*\(\s*(?:test|all\s*\(\s*(?:[^,()]+,\s*)*test\s*(?:,[^()]*)?\))\s*\)\s*\]')


def inspect(path, source):
    text = mask(source)
    lines = [m.start() for m in re.finditer('\n', text)]
    def line(pos):
        return bisect.bisect_left(lines, pos) + 1

    pairs, stack = {}, []
    for m in DELIM.finditer(text):
        i, ch = m.start(), m[0]
        if ch in '({[':
            stack.append(i)
        else:
            a = stack.pop()
            if (text[a], ch) not in (('(', ')'), ('[', ']'), ('{', '}')):
                raise ValueError(f'{path}:{line(i)}: delimiter mismatch')
            pairs[i], pairs[a] = a, i
    if stack:
        raise ValueError(f'{path}: unclosed delimiters')

    def previous(pos):
        while pos and text[pos - 1].isspace():
            pos -= 1
        return pos

    def attributes(pos):
        attrs = []
        cursor = previous(pos)
        while cursor and text[cursor - 1] == ']':
            a = previous(pairs[cursor - 1])
            if not a or text[a - 1] != '#':
                break
            attrs.append((a - 1, cursor))
            cursor = previous(a - 1)
        return attrs

    def doc(pos, attrs):
        # Between preceding syntax and this item there may be docs on either
        # side of an intervening derive/cfg attribute.
        begin = attrs[-1][0] if attrs else pos
        return bool(re.search(r'(?m)^\s*///(?!/)|/\*\*(?!\*)|#\s*\[\s*doc\s*=', source[previous(begin):pos]))

    terminator = re.compile(r'[({;\[]')
    def body(pos):
        while m := terminator.search(text, pos):
            a = m.start()
            if text[a] in '{;':
                return a
            pos = pairs[a] + 1
        raise ValueError(f'{path}:{line(pos)}: no item terminator')

    member_token = re.compile(r'\s*(?:#\s*\[|(?P<name>\w+))')
    separator = re.compile(r'[,<>(){}\[\]]')
    def members(begin):
        end, pos = pairs[begin], begin+1
        while (m := member_token.match(text, pos, end)):
            pos = m.end()
            if not m['name']:
                pos = pairs[pos-1]+1
                continue
            yield m.start('name'), m['name'], pos
            angle = 0
            while (sep := separator.search(text, pos, end)):
                j = sep.start()
                pos = pairs[j]+1 if text[j] in '({[' else j+1
                if text[j]=='<': angle+=1
                if text[j]=='>': angle=max(0,angle-1)
                if text[j]==',' and not angle: break
            else: break

    funcs, traits, docs, modules, regions = [], [], [], [], []
    contexts = []
    inline_mods = []
    occurrences = {}
    for m in ITEM.finditer(text):
        kind, name = m[1] or m[3], m[2] or ''
        if kind == 'fn' and not re.match(r'\s*[(<]', text[m.end():m.end()+100]):
            continue
        # Ignore 'impl Trait' return/argument types: only a block-level impl
        # whose preceding token closes an item or attribute can own methods.
        prev = previous(m.start())
        if kind == 'impl' and prev and text[prev-1] not in '{};]':
            continue
        b = body(m.end())
        while contexts and contexts[-1][0] <= m.start():
            contexts.pop()
        qual = QUAL.search(text, max(0, m.start()-120), m.start())
        start = qual.start() if qual else m.start()
        attrs = attributes(start)
        raw_attrs = '\n'.join(source[a:e] for a,e in attrs)
        test = bool(TEST.search(raw_attrs))
        is_cfg = bool(CFG_TEST.search(raw_attrs))
        end = pairs[b] if text[b] == '{' else b
        if test or is_cfg:
            regions.append((line(attrs[-1][0]), line(end)))
        if kind == 'mod' and text[b] == ';':
            custom = re.search(r'#\s*\[\s*path\s*=\s*"([^"]+)"', raw_attrs)
            modules.append((name, custom[1] if custom else '', is_cfg, line(m.start()),
                            '/'.join(c[2] for c in contexts if c[1] == 'mod')))
        if kind == 'fn':
            if contexts and contexts[-1][1] == 'trait':
                t = contexts[-1][3]
                t[2 if text[b] == ';' else 3] += 1
                if t[4] and not doc(start, attrs):
                    docs.append((line(start), t[4], 'trait-method', t[1]+'::'+name))
            if text[b] == '{':
                ident = '::'.join([*(c[2] for c in contexts), name])
                n = occurrences[ident] = occurrences.get(ident, 0) + 1
                funcs.append((line(start), line(end), ident if n == 1 else f'{ident}#{n}', test))
        elif text[b] == '{':
            trait = None
            if kind == 'mod':
                inline_mods.append((b, end, name))
            if kind == 'trait':
                vis = text[start:m.start()].strip()
                trait = [line(m.start()), name, 0, 0, vis if vis.startswith('pub') else '']
                traits.append(trait)
            if kind == 'impl':
                name = ' '.join(text[m.start():b].split()).split(' where ')[0]
            contexts.append((end, kind, name, trait))

    # Handle test-only consts, imports, static helpers etc., not just mod/fn.
    for m in CFG_TEST.finditer(text):
        i = m.end()
        while (extra := re.match(r'\s*#\s*\[', text[i:i+100])):
            i = pairs[i + extra.end()-1] + 1
        # cfg also decorates fields, arguments, match arms and statements.
        # A field ends at its comma, not the next function's closing brace.
        if re.match(r'\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+)?(?:fn|mod|trait|enum|struct|impl)\b',text[i:i+100]):
            b = body(i)
            end = pairs.get(b,b)
        else:
            pos = i
            while term := re.compile(r'[({\[;,})\]]').search(text,pos):
                b = term.start()
                if text[b] in '([' or (text[b]=='{' and re.match(r'\s*=>',text[pairs[b]+1:pairs[b]+48])):
                    pos = pairs[b]+1
                else:
                    end = pairs[b] if text[b]=='{' else b-1 if text[b] in '})]' else b
                    break
            else: raise ValueError(f'{path}:{line(i)}: unterminated cfg item')
        regions.append((line(m.start()), line(end)))
    for m in PUBLIC.finditer(text):
        if not doc(m.start(), attributes(m.start())):
            docs.append((line(m.start()), 'pub('+m['restricted']+')' if m['restricted'] else 'pub', m['kind'] or 'field', m['name'] or m['field']))
        if m['kind'] == 'enum':
            vis = 'pub('+m['restricted']+')' if m['restricted'] else 'pub'
            b = body(m.end())
            for start,name,after in members(b):
                ident = m['name']+'::'+name
                if not doc(start,attributes(start)): docs.append((line(start),vis,'variant',ident))
                if fields := re.compile(r'\s*\{').match(text,after,pairs[b]):
                    for s,field,_ in members(fields.end()-1):
                        if not doc(s,attributes(s)): docs.append((line(s),vis,'variant-field',ident+'::'+field))
    attrs = [(m.start(), pairs[m.end()-1]) for m in re.finditer(r'#\s*!?\s*\[',text)]
    sites = []
    for m in SITE.finditer(text):
        token = re.sub(r'\s+', '', m[0])
        if token != 'allow' or any(a < m.start() < b for a,b in attrs):
            sites.append((line(m.start()), token))
    imports = []
    for m in re.finditer(r'\buse\s+([\w\s:{},*]+);', text):
        prefix, group, current = [], [], []
        scope = tuple(name for a,b,name in inline_mods if a < m.start() < b)
        # Flatten use trees without guessing which item a re-export names.
        for token in re.findall(r'\w+|[{},*]', re.sub(r'\bas\s+\w+', '', m[1])) + [',']:
            if token == '{':
                group.append(prefix); prefix = prefix + current; current = []
            elif token in ',}':
                if current:
                    imports.append((line(m.start()),scope,tuple(prefix + current)))
                current = []
                if token == '}': prefix = group.pop()
            else: current.append(token)
    first_item = re.search(r'(?m)^\s*(?:pub\b|use\b|mod\b|(?:async\s+)?fn\b|struct\b|enum\b|impl\b|type\b|const\b|trait\b|macro_rules!)', text)
    header = source[:first_item.start()+len(first_item[0])-len(first_item[0].lstrip())] if first_item else source
    return dict(functions=funcs, traits=traits, docs=docs, modules=modules, test_regions=regions, sites=sites, imports=imports,
                crate_doc=bool(re.search(r'(?m)^\s*//!|/\*!|^\s*#!\[doc\s*=', header)))


def resolve_module(path, name, custom, parents, files):
    p = PurePosixPath(path)
    child = p.parent if p.stem in ('lib', 'main', 'mod') or '/tests/' in path else p.with_suffix('')
    if custom:
        options = [p.parent / parents / custom]
    else:
        folder = child / parents
        options = [folder / (name + '.rs'), folder / name / 'mod.rs']
    return next((str(o) for o in options if str(o) in files), None)
