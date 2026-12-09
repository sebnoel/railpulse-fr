const fs = require('fs');
let h = fs.readFileSync('www/index.html', 'utf8');

h = h.replace(
  'panel.innerHTML = "<div class="option-item"><div class="option-title">Aucun train trouvé sur cet axe</div></div>";',
  'panel.innerHTML = \'<div class="option-item"><div class="option-title">Aucun train trouvé sur cet axe</div></div>\';'
).replace(
  'return "<div class="option-item" onclick="selectItineraryOption(" + idx + ")"><div><div class="option-title">" + opt.label + "</div><div class="option-sub">" + opt.sub + "</div></div><span class="badge " + bCls + "">" + bTxt + "</span></div>";',
  'return \'<div class="option-item" onclick="selectItineraryOption(\' + idx + \')"><div><div class="option-title">\' + opt.label + \'</div><div class="option-sub">\' + opt.sub + \'</div></div><span class="badge \' + bCls + \'">\' + bTxt + \'</span></div>\';'
).replace(
  'badge.textContent = t1.delayMin > 0 ? ("+" + t1.delayMin + " min") : "À l\'heure";',
  'badge.textContent = t1.delayMin > 0 ? ("+" + t1.delayMin + " min") : "À l’heure";'
).replace(
  'listEl.innerHTML = allS.map(st => "<div class="stop-row" + (st.passed ? " passed" : "") + ""><div class="stop-left"><span class="stop-dot"></span><span>" + st.name + " <small>(" + st.tid + ")</small></span></div><span class="stop-time">" + st.time + "</span></div>").join("");',
  'listEl.innerHTML = allS.map(st => \'<div class="stop-row\' + (st.passed ? \' passed\' : \'\') + \'"><div class="stop-left"><span class="stop-dot"></span><span>\' + st.name + \' <small>(\' + st.tid + \')</small></span></div><span class="stop-time">\' + st.time + \'</span></div>\').join(\'\');'
);

const script = h.split('<script>')[1].split('</script>')[0];
new Function(script);
fs.writeFileSync('www/index.html', h);
console.log('Syntaxe JS validée à 100% !');
