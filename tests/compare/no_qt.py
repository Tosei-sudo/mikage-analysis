"""
比べるテストで、MIKAGE の画面のファイル（mikage/ui/…）の、画面を出さない関数だけを Qt も QGIS もなしで動かすための代わり。
`import no_qt` のあとに `mikage.ui` を読む。qgis・osgeo の名前はどれも、何を呼んでも何もしない Stub になる。表（QTableWidget）と
その項目だけは、書かれた文字を覚える。
"""
import importlib.abc
import importlib.machinery
import sys
import types


class _Any(type):
    def __getattr__(cls, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Stub()


class Stub(metaclass=_Any):
    def __init__(self, *_a, **_k):
        pass

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Stub()

    def __call__(self, *_a, **_k):
        return Stub()

    def __iter__(self):
        return iter(())

    def __index__(self):  # 数（列の数など）を聞かれたら 0
        return 0

    def __or__(self, _other):
        return self

    __ror__ = __and__ = __or__

    def tr(self, text, *_a):
        return text


class QTableWidgetItem(Stub):
    def __init__(self, text=""):
        self.said, self.kept, self.state, self.color = str(text), {}, None, None

    def text(self):
        return self.said

    def data(self, role):
        return self.kept.get(role)

    def setData(self, role, value):
        self.kept[role] = value

    def checkState(self):
        return self.state

    def setCheckState(self, state):
        self.state = state

    def setForeground(self, color):
        self.color = color


class QTableWidget(Stub):
    def __init__(self, rows=0, _columns=0, *_a):
        self.rows, self.cells = rows, {}

    def rowCount(self):
        return self.rows

    def setRowCount(self, n):
        self.rows = n
        self.cells = {at: x for at, x in self.cells.items() if at[0] < n}

    def item(self, row, col):
        return self.cells.get((row, col))

    def setItem(self, row, col, item):
        self.cells[(row, col)] = item


class QColor(Stub):
    def __init__(self, name="", *_a):
        self.name = name


class QBrush(Stub):
    def __init__(self, color=None, *_a):
        self.color = color


class Qt:
    class CheckState:
        Checked, Unchecked = "ある", "ない"

    class ItemDataRole:
        UserRole = 256


for _part in ("ItemFlag", "TextInteractionFlag", "AlignmentFlag", "Orientation", "Key", "KeyboardModifier", "PenStyle", "BrushStyle", "MouseButton", "CursorShape",
              "WidgetAttribute", "WindowType", "DockWidgetArea", "ToolButtonStyle", "ScrollBarPolicy", "FocusPolicy", "ShortcutContext", "ContextMenuPolicy"):
    setattr(Qt, _part, Stub())

KNOWN = {"QTableWidget": QTableWidget, "QTableWidgetItem": QTableWidgetItem, "QColor": QColor, "QBrush": QBrush, "Qt": Qt}


class _Module(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        found = KNOWN.get(name) or type(name, (Stub,), {})
        setattr(self, name, found)
        return found


class _Finder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name, _path=None, _target=None):
        return importlib.machinery.ModuleSpec(name, self, is_package=True) if name.split(".")[0] in ("qgis", "osgeo", "processing") else None

    def create_module(self, spec):
        return _Module(spec.name)

    def exec_module(self, module):
        pass


sys.meta_path.insert(0, _Finder())
