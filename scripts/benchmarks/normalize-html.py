"""Compare the visible markup of two server-rendered HTML pages.

Why: benchmarks/commerce-ts/README.md claims that the commerce twin renders the
same markup as the Haxe app. This script is how that claim was checked.
What: it parses a page into an element tree, one line per element or text run,
and diffs two such trees. Before the diff it drops <script> and <template>
elements with their content, drops HTML comments, joins neighbouring text,
turns each run of whitespace into one space, drops text that is only
whitespace, and sorts the attributes of each element.
How: save the pages with `curl` from `next start`, then run
  python3 -I scripts/benchmarks/normalize-html.py <a.html> <b.html>
to print a unified diff of the two trees (only the `===` line when they are
the same), or
  python3 -I scripts/benchmarks/normalize-html.py <page.html>
to print the tree of one page. It needs only the Python standard library.
"""
import difflib
import re
import sys
from html.parser import HTMLParser

VOID = {"img", "br", "meta", "link", "input", "hr", "source"}


class Normalizer(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.depth, self.skip, self.text = [], 0, 0, ""

    def flush(self):
        text = re.sub(r"\s+", " ", self.text)
        if text.strip():
            self.out.append("  " * self.depth + "#" + text)
        self.text = ""

    def handle_starttag(self, tag, attrs):
        if self.skip or tag in ("script", "template"):
            if tag not in VOID:
                self.skip += 1
            return
        self.flush()
        rendered = " ".join(f'{k}="{v}"' for k, v in sorted(attrs))
        self.out.append("  " * self.depth + f"<{tag} {rendered}>")
        if tag not in VOID:
            self.depth += 1

    def handle_endtag(self, tag):
        if self.skip:
            if tag not in VOID:
                self.skip -= 1
            return
        if tag in VOID:
            return
        self.flush()
        self.depth -= 1

    def handle_data(self, data):
        if not self.skip:
            self.text += data


def normalize(path):
    parser = Normalizer()
    with open(path, encoding="utf8") as handle:
        parser.feed(handle.read())
    parser.flush()
    return parser.out


def main(paths):
    if len(paths) == 1:
        print("\n".join(normalize(paths[0])))
    elif len(paths) == 2:
        left, right = paths
        print(f"=== {left} vs {right}")
        for line in difflib.unified_diff(normalize(left), normalize(right), left, right, lineterm="", n=1):
            print(line)
    else:
        sys.exit("usage: normalize-html.py <a.html> [<b.html>]")


if __name__ == "__main__":
    main(sys.argv[1:])
