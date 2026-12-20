import { Product } from "../../models/runtime.js";
import { escapeRegex } from "./domain.js";

const vietnameseLetters = {
  a: "aàáảãạăằắẳẵặâầấẩẫậ", e: "eèéẻẽẹêềếểễệ", i: "iìíỉĩị",
  o: "oòóỏõọôồốổỗộơờớởỡợ", u: "uùúủũụưừứửữự", y: "yỳýỷỹỵ", d: "dđ",
};

export function skuOrNamePattern(value) {
  const folded = value.toLocaleLowerCase("vi").normalize("NFD")
    .replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/\s+/g, " ").trim();
  const pattern = Array.from(folded, letter => {
    if (letter === " ") return "\\s+";
    if (letter === "d") return "[dđ]";
    // Match precomposed vowels as well as decomposed tone and vowel marks in older names.
    if (vietnameseLetters[letter]) return "[" + vietnameseLetters[letter] + "][\u0300-\u036f]{0,2}";
    return escapeRegex(letter);
  }).join("");
  return new RegExp(pattern, "i");
}

export function skuOrNameFilter(value) {
  const pattern = skuOrNamePattern(value);
  return { $or: [{ sku: pattern }, { name: pattern }] };
}

export async function findProductIdsBySkuOrName(value) {
  const products = await Product.find(skuOrNameFilter(value)).select("_id").lean();
  return products.map(product => product._id);
}
