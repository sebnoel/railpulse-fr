const fs = require('fs');
let h = fs.readFileSync('www/index.html', 'utf8');

h = h.replace(
  'const html = "<div class="train-marker-wrap" style="transform: rotate(" + rot + "deg);"><div class="heading-arrow"></div><div class="" + cls + "" style="transform: rotate(-" + rot + "deg);">" + lbl + "</div></div>";',
  'const html = \'<div class="train-marker-wrap" style="transform: rotate(\' + rot + \'deg);"><div class="heading-arrow"></div><div class="\' + cls + \'" style="transform: rotate(-\' + rot + \'deg);">\' + lbl + \'</div></div>\';'
);

const script = h.split('<script>')[1].split('</script>')[0];
new Function(script);
fs.writeFileSync('www/index.html', h);
console.log('Syntaxe JS validée à 100% !');
