"""Dependency-free Russian TTS preprocessing, no change to STT or game text."""
import re
ONES = ('ноль','один','два','три','четыре','пять','шесть','семь','восемь','девять')
TEENS=('десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать')
TENS=('', '', 'двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто')
HUNDREDS=('', 'сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот')
def plural(n, forms):
    return forms[2] if 11 <= n%100 <= 14 else forms[0] if n%10 == 1 else forms[1] if 2 <= n%10 <= 4 else forms[2]
def number(n, feminine=False):
    if n<0:return 'минус '+number(-n,feminine)
    if n==0:return ONES[0]
    if n>=10**12:return ' '.join(ONES[int(c)] for c in str(n))
    out=[]
    for unit,forms in [(10**9,('миллиард','миллиарда','миллиардов')),(10**6,('миллион','миллиона','миллионов')),(1000,('тысяча','тысячи','тысяч'))]:
        q,n=divmod(n,unit)
        if q:out.extend((number(q,unit==1000),plural(q,forms)))
    if n>=100:out.append(HUNDREDS[n//100]);n%=100
    if 10<=n<20:out.append(TEENS[n-10]);n=0
    elif n>=20:out.append(TENS[n//10]);n%=10
    if n:out.append(('одна' if n==1 else 'две') if feminine and n in (1,2) else ONES[n])
    return ' '.join(out)
def normalize_tts(text):
    text=re.sub(r'\b(\d+)\s*/\s*(\d+)\b',r'\1 из \2',text)
    text=re.sub(r'(?<=\d)…(?=-?\d)',' — ',text)
    def replace(m):
        raw=m.group();split=re.split(r'[.,]',raw,maxsplit=1);whole=split[0]
        if len(whole.lstrip('-'))>12:return ' '.join(ONES[int(c)] if c.isdigit() else 'минус' for c in whole)
        result=number(int(whole))
        if len(split)>1:result+=' запятая '+ ' '.join(ONES[int(c)] for c in split[1])
        return result
    return re.sub(r'-?\d+(?:[.,]\d+)?',replace,text).replace('_',' ')
