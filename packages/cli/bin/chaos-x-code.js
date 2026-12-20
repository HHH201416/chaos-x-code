#!/usr/bin/env node
"use strict";

const { main } = require("../lib/cli");

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = typeof code === "number" ? code : 0;
  })
  .catch((err) => {
    console.error("chaos-x-code 运行出错：" + (err && err.message ? err.message : String(err)));
    process.exitCode = 1;
  });
