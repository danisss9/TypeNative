'use strict';

// Plain CommonJS with no .d.ts: TypeNative compiles it only under --allow-js
exports.add = function (a, b) {
  return a + b;
};

exports.greet = function (name) {
  return { message: 'hello ' + name, length: name.length };
};

exports.total = function (items) {
  let sum = 0;
  for (const item of items) sum += item.price * item.qty;
  return sum;
};

exports.VERSION = '1.0.0';
