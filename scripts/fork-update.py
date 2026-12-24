#!/usr/bin/env python3
"""Merge a GlassHouse release into this fork, and say what is left to do.

  scripts/fork-update.py              the newest release, tried and undone
  scripts/fork-update.py --keep       the same, on a new branch tv-<version>-tonspur
  scripts/fork-update.py --keep 0.196.0

Works on the commit checked out, in a worktree of its own, so the checkout
stays as it is. Conflicts solved in the fork's earlier merges are solved the
same way (git rerere, taught from those merges). Where both sides only added
to a list, a translation file or a paragraph, both additions are kept. Code
both changed is never guessed at: it is listed, with the worktree to solve it
in. With nothing left, the merge is committed and scripts/check-all.sh --quick
runs. Never pushes and never touches a TV.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
UPSTREAM = 'https://github.com/rorygallagher2024/glasshouse.git'
# How many of the fork's earlier merges to learn from.
LEARN = 3
HUNK = re.compile(r'<<<<<<< [^\n]*\n(.*?)\|\|\|\|\|\|\| [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n', re.S)
# Text and lists, where a merge word by word cannot break the logic of code.
WORDWISE = re.compile(r'\.md$|^server/deploy\.sh$|^scripts/check-[\w-]+\.py$')


def git(*args, cwd=ROOT, check=True):
    r = subprocess.run(['git', '-c', 'merge.conflictStyle=diff3', '-c', 'rerere.enabled=true', '-c', 'rerere.autoupdate=true'] + list(args),
                       cwd=cwd, capture_output=True, text=True)
    if check and r.returncode:
        sys.exit('git ' + ' '.join(args) + ' failed:\n' + r.stderr.strip())
    return r.stdout.strip() if check else r


def merge_words(ours, base, theirs):
    """A three-way merge a word at a time; None where both changed the same words."""
    with tempfile.TemporaryDirectory() as tmp:
        names = []
        for name, text in (('ours', ours), ('base', base), ('theirs', theirs)):
            path = os.path.join(tmp, name)
            with open(path, 'w', encoding='utf-8') as f:
                f.write(''.join(w.replace('\n', '\x01') + '\n' for w in re.findall(r'\s+|\w+|[^\w\s]', text)))
            names.append(path)
        r = subprocess.run(['git', 'merge-file', '-p'] + names, capture_output=True, text=True)
    return r.stdout.replace('\n', '').replace('\x01', '\n') if r.returncode == 0 else None


def unique_keys(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ValueError('a key twice')
    return dict(pairs)


def solve(name, text):
    """text with the conflicts solved that need no judgement."""
    def one(m):
        ours, base, theirs = m.groups()
        if name.startswith('server/assets/i18n/') and not base.strip():
            return ours + theirs
        merged = merge_words(ours, base, theirs) if WORDWISE.search(name) else None
        return m.group(0) if merged is None else merged
    out = HUNK.sub(one, text)
    if name.endswith('.json') and '<<<<<<< ' not in out:
        try:
            json.loads(out, object_pairs_hook=unique_keys)
        except ValueError:
            return text
    return out


def learn(tree, head):
    for merge in git('rev-list', '--merges', '--first-parent', '-n', str(LEARN), head).split():
        parents = git('rev-list', '--parents', '-n', '1', merge).split()[1:]
        if len(parents) != 2:
            continue
        git('checkout', '-q', '--detach', parents[0], cwd=tree)
        if git('merge', '--no-commit', '--no-ff', parents[1], cwd=tree, check=False).returncode:
            git('checkout', '-q', merge, '--', '.', cwd=tree)
            git('rerere', cwd=tree)
        git('reset', '-q', '--hard', cwd=tree)


def main():
    args = [a for a in sys.argv[1:] if a != '--keep']
    keep = '--keep' in sys.argv
    if any(a.startswith('-') for a in args) or len(args) > 1:
        sys.exit(__doc__)
    git('fetch', '-q', '--tags', UPSTREAM)
    # The release's even versions only: 0.194.90 and up are previews of the next.
    releases = [t for t in git('tag', '--sort=-v:refname', '-l', 'v*').split() if re.match(r'^v\d+\.\d+\.\d$', t)]
    tag = 'v' + args[0].lstrip('v') if args else releases[0]
    head = git('rev-parse', 'HEAD')
    if git('merge-base', '--is-ancestor', tag, head, check=False).returncode == 0:
        print(tag + ' is already in this branch.')
        return 0
    branch = 'tv-' + re.sub(r'\.0$', '', tag[1:]) + '-tonspur'
    if keep and git('branch', '--list', branch):
        sys.exit('The branch ' + branch + ' is there already.')
    # Beside the checkout: some tests fail in a copy under /tmp.
    tree = tempfile.mkdtemp(prefix='.fork-update-', dir=ROOT.parent)
    git('worktree', 'add', '-q', '--detach', tree, head)
    done = False
    try:
        learn(tree, head)
        git('checkout', '-q', *(['-b', branch] if keep else ['--detach']), head, cwd=tree)
        merged = git('merge', '--no-commit', '--no-ff', tag, cwd=tree, check=False)
        conflicts = len(re.findall(r'^CONFLICT', merged.stdout, re.M))
        left = []
        for name in git('diff', '--name-only', '--diff-filter=U', cwd=tree).split('\n'):
            if not name:
                continue
            path = pathlib.Path(tree, name)
            text = path.read_text(encoding='utf-8') if path.exists() else '<<<<<<< deleted'
            out = solve(name, text)
            if '<<<<<<< ' in out:
                left.append((name, max(1, out.count('\n<<<<<<< '))))
            else:
                path.write_text(out, encoding='utf-8')
                git('add', name, cwd=tree)
        print('%s: %d files in conflict, %d solved, %d left' % (tag, conflicts, conflicts - len(left), len(left)))
        for name, n in left:
            print('  %s (%d)' % (name, n))
        if left:
            done = not keep
            return 1
        git('-c', 'user.name=fork-update', '-c', 'user.email=noreply@localhost', 'commit', '-q', '-m', 'Merge ' + tag + ' into the fork', cwd=tree)
        modules = ROOT / 'node_modules'
        if modules.exists() and not os.path.exists(tree + '/node_modules'):
            os.symlink(modules, tree + '/node_modules')
        ok = subprocess.run(['scripts/check-all.sh', '--quick'], cwd=tree).returncode == 0
        print('Checks passed.' if ok else 'Checks failed: see above.')
        done = ok or not keep
        return 0 if ok else 1
    finally:
        if done:
            git('worktree', 'remove', '--force', tree, check=False)
            shutil.rmtree(tree, ignore_errors=True)
            if keep:
                print('On the branch ' + branch + '.')
        elif keep:
            print('To finish, on ' + branch + ' in ' + tree)
        else:
            git('worktree', 'remove', '--force', tree, check=False)


if __name__ == '__main__':
    sys.exit(main())
