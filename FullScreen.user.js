// ==UserScript==
// @name         Poki Fullscreener
// @namespace    https://poki.com/
// @version      1.0
// @author       Bjarnos
// @description  Poki fullscreen games
// @match        https://poki.com/*/g/*
// @icon         https://icons.duckduckgo.com/ip2/poki.com.ico
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    const i = setInterval(() => {
        let gameDiv = document.getElementById('game-player');
        if (!gameDiv) return;

        clearInterval(i);

        gameDiv.style.position = 'fixed';
        gameDiv.style.top = '0';
        gameDiv.style.left = '0';
        gameDiv.style.width = '100vw';
        gameDiv.style.height = '100vh';
        gameDiv.style.zIndex = '9999';
        gameDiv.style.backgroundColor = 'black';

        document.body.style.overflow = 'hidden';
        document.documentElement.style.overflow = 'hidden';

        let rootDiv = document.getElementById('app-root');
        rootDiv.innerHTML = ""; // don't erase body because it causes errors
        document.body.appendChild(gameDiv);
    }, 500);
})();