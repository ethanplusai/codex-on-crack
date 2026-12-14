"""Score a restricted expression in an isolated, short-lived process."""
import ast, json, sys, builtins, resource, signal
signal.alarm(2)
resource.setrlimit(resource.RLIMIT_CPU,(1,2))
functions={k:getattr(builtins,k) for k in 'len int str float sum min max sorted abs round bool any all list set'.split()}
methods=set('count strip lower upper replace split startswith endswith get find index join lstrip rstrip capitalize title isdigit isalpha rfind removesuffix removeprefix'.split())
allowed=(ast.Expression,ast.Load,ast.Constant,ast.Name,ast.Subscript,ast.Slice,ast.IfExp,ast.UnaryOp,ast.BinOp,ast.BoolOp,ast.Compare,ast.Call,ast.Attribute,ast.List,ast.Tuple,ast.Dict,ast.Set,ast.Eq,ast.NotEq,ast.Lt,ast.Gt,ast.LtE,ast.GtE,ast.Is,ast.IsNot,ast.In,ast.NotIn,ast.And,ast.Or,ast.Not,ast.USub,ast.UAdd,ast.Add,ast.Sub,ast.Mult,ast.Div,ast.FloorDiv,ast.Mod)
def safe(v):
    if isinstance(v,(int,float)) and abs(v)>1e10: raise ValueError()
    if isinstance(v,(list,str,set,dict,tuple)) and len(v)>2048: raise ValueError()
    return v
class Bound(ast.NodeTransformer):
    def visit_BinOp(self,n):
        self.generic_visit(n)
        return ast.Call(ast.Name('bounded',ast.Load()),[ast.Constant(type(n.op).__name__),n.left,n.right],[])
    def visit_Call(self,n):
        self.generic_visit(n)
        return ast.Call(ast.Name('safe',ast.Load()),[n],[])
def bounded(op,a,b):
    import operator
    if op=='Mult' and not all(isinstance(x,(float,int)) for x in (a,b)) and max(abs(x) for x in (a,b) if isinstance(x,int))>128: raise ValueError()
    if op=='Mod' and isinstance(a,str): raise ValueError()
    return safe(getattr(operator,{'Mult':'mul','Div':'truediv'}.get(op,op.lower()))(a,b))
def score(expr,cases):
    if len(expr)>400: return 0
    tree=ast.parse(expr.strip(),mode='eval')
    if len(list(ast.walk(tree)))>130:return 0
    for n in ast.walk(tree):
        if not isinstance(n,allowed):return 0
        if isinstance(n,ast.Constant):safe(n.value)
        if isinstance(n,ast.Name) and n.id not in {'x',*functions}: return 0
        if isinstance(n,ast.Attribute) and n.attr not in methods:return 0
        if isinstance(n,ast.Call) and not (isinstance(n.func,ast.Attribute) or isinstance(n.func,ast.Name) and n.func.id in functions):return 0
    code=compile(ast.fix_missing_locations(Bound().visit(tree)),'<restricted>','eval')
    passed=0
    for x,y in cases:
        try:
            actual=eval(code,{'__builtins__':{},**functions,'safe':safe,'bounded':bounded,'x':x})
            passed+=int(type(actual)==type(y) and actual==y)
        except Exception:pass
    return passed
if __name__=='__main__':
    try:print(score(*json.load(sys.stdin)))
    except Exception:print(0)
