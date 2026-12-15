/*
    ***** BEGIN LICENSE BLOCK *****
    
    Copyright © 2009 Center for History and New Media
                     George Mason University, Fairfax, Virginia, USA
                     http://zotero.org
    
    This file is part of Zotero.
    
    Zotero is free software: you can redistribute it and/or modify
    it under the terms of the GNU Affero General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.
    
    Zotero is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU Affero General Public License for more details.
    
    You should have received a copy of the GNU Affero General Public License
    along with Zotero.  If not, see <http://www.gnu.org/licenses/>.
    
	
	Utilities based in part on code taken from Piggy Bank 2.1.1 (BSD-licensed)
	
    ***** END LICENSE BLOCK *****
*/

// The members of Zotero.Utilities.Internal in chrome/content/zotero/xpcom/utilities_internal.js that normalizeForSearch reads.
Zotero.Utilities.Internal = {
	_searchNormalizeMap: {
		'ø': 'o',
		'œ': 'oe',
		'æ': 'ae',
		'ł': 'l',
		'đ': 'd',
		'ð': 'd',
		'þ': 'th',
		'ß': 'ss',
		'ı': 'i',
		'⁄': '/'
	},

	_searchFormattingTagRE: /<\/?(?:i|b|sub|sup)>|<span (?:style="font-variant:small-caps;"|class="nocase")>|<\/span>/g,

	normalizeForSearch: function (str) {
		if (!str) {
			return str;
		}
		let map = Zotero.Utilities.Internal._searchNormalizeMap;
		// Strip supported formatting tags so they don't break phrase matches or match themselves
		if (str.includes('<')) {
			str = str.replace(Zotero.Utilities.Internal._searchFormattingTagRE, '');
		}
		return str.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
			.replace(/[\u00f8\u0153\u00e6\u0142\u0111\u00f0\u00fe\u00df\u0131\u2044]/g, c => map[c])
			// Fold typographic quotes and dashes to their ASCII forms, which NFKD leaves alone, so
			// curly quotes and en/em dashes in stored text (from a word processor or translator)
			// match the straight quotes and hyphens typed in a search. Dashes all fold to a single
			// hyphen, since that's what a search is typed with.
			.replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
			.replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
			.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
			// Recompose (NFC) so kana and Hangul that NFKD split apart -- が into か + dakuten,
			// 한 into jamo -- are put back together. Otherwise their decomposed forms would
			// substring-match shorter ones under LIKE/instr (か matching が, 하 matching 한). Latin
			// folding is unaffected: its diacritics were already stripped above, so nothing is
			// left to recompose.
			.normalize('NFC');
	},
};
