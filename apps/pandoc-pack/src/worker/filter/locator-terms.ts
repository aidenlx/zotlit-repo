const labels =
  "book chapter column figure folio issue line note opus paragraph part section sub-verbo verse volume".split(
    " ",
  );
const rows = {
  af: "boek|hoofstuk|kolom|figuur|folio|nommer|reël|aantekening|opus|paragraaf|deel|afdeling|sub verbo|vers|volume",
  ar: "كتاب|فصل|عمود|رسم توضيحي|ورقة|عدد|سطر|ملاحظة|نوته موسيقية|فقرة|جزء|قسم|تفسير فرعي|بيت شعر|مجلد",
  "bal-pk":
    "کتاب|در|تنب|تسویر|پولیو|تاک|بند|نوٹ|کارنامه|بهرگ|بهر|باب|زیر کلمه|لچه|جلد",
  bg: "книга|глава|колона|фигура|фолио|брой|ред|бележка|опус|абзац|част|раздел|под раздел|стихотворение|том",
  "brh-pk":
    "کتاب|در|کالم|تصویر|فولیو|شمارہ|قطار|نوٹ|کارنامہ|بہرگ|حصہ|جز|زیر کلمہ|شعر|جلد",
  ca: "llibre|capítol|columna|figura|foli|número|línia|nota|opus|paràgraf|part|secció|sub voce|vers|volum",
  cs: "kniha|kapitola|sloupec|obrázek|list|číslo|řádek|poznámka|opus|odstavec|část|sekce|pod heslem|verš|ročník",
  cy: "llyfr|pennod|colofn|ffigwr|ffolio|rhifyn|llinell|nodyn|opus|paragraff|rhan|adran|sub verbo|pennill|cyfrol",
  da: "bog|kapitel|kolonne|figur|folio|nummer|linje|note|opus|afsnit|del|paragraf|sub voce|vers|bind",
  de: "Buch|Kapitel|Spalte|Abbildung|Blatt|Nummer|Zeile|Anmerkung|Opus|Absatz|Teil|Abschnitt|sub verbo|Vers|Band",
  el: "βιβλίο|κεφάλαιο|στήλη|εικόνα|φάκελος|τεύχος|σειρά|σημείωση|έργο|παράγραφος|μέρος|τμήμα|λήμμα|στίχος|τόμος",
  en: "book|chapter|column|figure|folio|issue|line|note|opus|paragraph|part|section|sub verbo|verse|volume",
  es: "libro|capítulo|columna|figura|folio|número|línea|nota|opus|párrafo|parte|sección|sub voce|verso|volumen",
  et: "raamat|peatükk|veerg|joonis|foolio|number|rida|viide|opus|lõik|osa|alajaotis|sub verbo|värss|köide",
  eu: "liburua|kapitulua|zutabea|irudia|orria|zenbakia|lerroa|oharra|obra|paragrafoa|zatia|atala|sub voce|bertsoa|liburukia",
  fa: "کتاب|فصل|ستون|تصویر|برگ|شماره|خط|یادداشت|قطعه|پاراگراف|بخش|قسمت|در ذیلِ واژه|بیت|جلد",
  fi: "kirja|luku|palsta|kuva|folio|numero|rivi|huomautus|opus|kappale|osa|§|sub verbo|säkeistö|volyymi",
  fr: "livre|chapitre|colonne|figure|folio|numéro|ligne|note|opus|paragraphe|partie|section|sub verbo|verset|volume",
  "gl-es":
    "libro|capítulo|columna|figura|folio|número|liña|nota|opus|parágrafo|parte|sección|sub verbo|verso|volume",
  he: "ספר|פרק|טור|איור|פוליו|מספר|שורה|הערה|אופוס|פיסקה|חלק|סעיף|sub verbo|פסוק|כרך",
  "hi-in":
    "पुस्तक|अध्याय|कॉलम|चित्र|पर्ण|संख्या|पंक्ति|नोट|opus|अनुच्छेद|भाग|अनुभाग|sub verbo|पद|वॉल्यूम",
  hr: "knjiga|poglavlje|stupac|crtež|folija|izdanje|red|bilješka|djelo|pasus|dio|odjeljak|sub verbo|stih|svezak",
  hu: "könyv|fejezet|oszlop|ábra|fóliáns|szám|sor|jegyzet|mű|bekezdés|rész|szakasz|sub verbo|versszak|kötet",
  "hy-am":
    "գիրք|գլուխ|սյունակ|պատկեր|թերթ|թողարկում|տող|ծանոթագրություն|երկ|պարբերություն|մաս|բաժին|տե՛ս գլխաբառ|բանատող|հատոր",
  id: "buku|bab|kolom|gambar|folio|nomor|baris|catatan|opus|paragraf|bagian|§|sub verbo|ayat|volume",
  is: "bók|kafli|dálkur|mynd|handrit|tölublað|lína|athugasemd|tónverk|málsgrein|hluti|§|sub verbo|vers|bindi",
  it: "libro|capitolo|colonna|figura|foglio|fascicolo|riga|nota|opera|paragrafo|parte|sezione|sub verbo|verso|volume",
  ja: "書籍|章|欄|図|面|号|行|註|作品|段落|部|節|における|詩歌|巻",
  km: "សៀវភៅ|ជំពូក|កាឡោន|តួលេខ|folio|ចំនួន|បន្ទាត់|កំណត់ចំណាំ|opus|កថាខណ្ឌ|pt.|ផ្នែក|sub verbo|verse|វ៉ុល",
  ko: "book|chapter|column|figure|folio|number|행|note|opus|단락|part|section|sub verbo|verse|volume",
  la: "liber|capitulum|columna|figura|folium|numerus|linea|nota|opus|paragraphus|pars|§|sub uerbo|versus|tomus",
  "lij-it":
    "libbro|cavo|colònna|figua|feuggio|fascicolo|riga|nòtta|euvia|paragrafo|parte|seçion|sub verbo|verso|volumme",
  lt: "knyga|skyrius|skiltis|iliustracija|lapas|numeris|eilutė|pastaba|kūrinys|pastraipa|dalis|poskyris|žiūrėk|eilėraštis|tomas",
  lv: "grāmata|nodaļa|sleja|ilustrācija|folio|numurs|rinda|piezīme|opuss|rindkopa|daļa|apakšnodaļa|skatīt|pants|sējums",
  mn: "ном|chapter|багана|figure|folio|тоо|шугам|note|opus|paragraph|part|section|sub verbo|verse|volume",
  "ms-my":
    "buku|bab|ruang|rajah|folio|isu|baris|catatan|opus|perenggan|fasal|bahagian|sub verbo|ayat|jilid",
  nb: "bok|kapittel|kolonne|figur|folio|nummer|linje|note|opus|avsnitt|del|paragraf|sub verbo|vers|bind",
  nl: "boek|hoofdstuk|column|figuur|folio|nummer|regel|aantekening|opus|paragraaf|deel|sectie|sub verbo|vers|volume",
  nn: "bok|kapittel|kolonne|figur|folio|nummer|linje|note|opus|avsnitt|del|paragraf|sub verbo|vers|bind",
  "pa-pk":
    "کتاب|کانڈ|کالم|تصویر|فولیو|شمارہ|قطار|نوٹ|کارنامہ|پیرا|حصہ|جز|زیر کلمہ|شعر|جلد",
  pl: "książka|rozdział|kolumna|rycina|folio|numer|wiersz|notatka|opus|akapit|część|sekcja|sub verbo|wers|tom",
  pt: "livro|capítulo|coluna|figura|fólio|número|linha|nota|opus|parágrafo|parte|secção|sub verbo|versículo|volume",
  "pt-br":
    "livro|capítulo|coluna|figura|fólio|número|linha|nota|opus|parágrafo|parte|seção|sub verbo|verso|volume",
  ro: "cartea|capitolul|coloana|figura|folioul|numărul|linia|nota|opusul|paragraful|partea|secțiunea|sub verbo|versetul|volumul",
  ru: "книга|глава|столбец|рисунок|лист|выпуск|строка|примечание|сочинение|параграф|часть|раздел|смотри|стих|том",
  sk: "kniha|kapitola|stĺpec|obrázok|list|číslo|riadok|poznámka|opus|odstavec|časť|sekcia|sub verbo|verš|zväzok",
  sl: "knjiga|poglavje|stolpec|slika|folio|številka|vrstica|opomba|opus|odstavek|del|odsek|sub verbo|verz|letnik",
  sr: "књига|поглавље|колона|цртеж|фолио|број|линија|белешка|опус|параграф|део|одељак|sub verbo|строфа|том",
  sv: "bok|kapitel|kolumn|figur|folio|nummer|rad|not|opus|stycke|del|avsnitt|sub verbo|vers|volym",
  th: "หนังสือ|บทที่|สดมภ์|รูปภาพ|หน้า|ฉบับที่|บรรทัดที่|บันทึก|บทประพันธ์|ย่อหน้า|ส่วนย่อย|หมวด|ใต้คำ|ร้อยกรอง|ปีที่",
  "tl-ph":
    "tomo|kabanata|kolum|pigura|folio|isyu|linya|talâ|opus|talata|bahagi|seksiyon|sub verbo|berso|vol.",
  tr: "kitap|bölüm|sütun|şekil|folyo|sayı|satır|not|eser|paragraf|kısım|blm.|madde|ayet|cilt",
  uk: "книга|розділ|графа|рисунок|фоліант|випуск|рядок|примітка|опус|абзац|частина|параграф|див.|вірш|том",
  vi: "sách|chương|cột|figure|folio|số|dòng|ghi chú|opus|đoạn|phần|mục|sub verbo|câu|tập",
  zh: "册|章|栏|图表|版|期|行|注脚|作品|段落|部分|节|另见|篇|卷",
  "zh-tw": "冊|章|欄|圖表|版|期|行|註腳|作品|段落|部分|節|另見|篇|卷",
};

export const LOCATOR_TERMS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = Object.fromEntries(
  Object.entries(rows).map(([locale, row]) => [
    locale,
    Object.fromEntries(row.split("|").map((term, i) => [labels[i]!, term])),
  ]),
);
