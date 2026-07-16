document.addEventListener('DOMContentLoaded', () => {
    const videoStream = document.getElementById('video-stream');
    const canvas = document.getElementById('canvas');
    const trackingCanvas = document.getElementById('tracking-canvas');
    const context = canvas.getContext('2d');
    const trackingContext = trackingCanvas.getContext('2d');

    const drawModeButton = document.getElementById('draw-mode');
    const changeColorButton = document.getElementById('change-color');
    const clearButton = document.getElementById('clear');
    const saveButton = document.getElementById('save');
    const clearHistoryButton = document.getElementById('clear-history');
    const colorPopup = document.getElementById('color-popup');
    const drawStatus = document.getElementById('draw-status');
    const colorChoices = Array.from(document.querySelectorAll('.color-choice'));

    let isDrawing = false;
    let brushColor = '#22d3ee';
    let brushSize = 8;
    let lastX = 0;
    let lastY = 0;
    let lastSaveAt = 0;
    let lastClearAt = 0;
    let lastColorChangeAt = 0;
    let smoothX = null;
    let smoothY = null;
    let targetX = null;
    let targetY = null;

    const glowPalette = [
        '#22d3ee',
        '#a855f7',
        '#f97316',
        '#f43f5e',
        '#3b82f6',
        '#84cc16',
        '#facc15'
    ];
    let glowIndex = 0;

    const socket = io();

    function clearAllCanvases() {
        context.clearRect(0, 0, canvas.width, canvas.height);
        trackingContext.clearRect(0, 0, trackingCanvas.width, trackingCanvas.height);
    }

    function showColorPopup() {
        colorPopup.classList.remove('hidden');
    }

    function hideColorPopup() {
        colorPopup.classList.add('hidden');
    }

    function setDrawStatus(mode) {
        if (!drawStatus) return;
        let html = '';
        switch(mode) {
            case 'active':
                html = '<div style="--c:#5ef0b0">DRAW: ACTIVE</div><div>STABILIZED</div>';
                break;
            case 'saving':
                html = '<div style="--c:#facc15">STATUS: SAVING...</div><div>PLEASE WAIT</div>';
                break;
            case 'clearing':
                html = '<div style="--c:#f43f5e">STATUS: CLEARING...</div><div>PLEASE WAIT</div>';
                break;
            case 'ready':
            default:
                html = '<div style="--c:#5ef0b0">DRAW: READY</div><div>STABILIZED</div>';
                break;
        }
        drawStatus.innerHTML = html;
    }

    function cycleColor() {
        glowIndex = (glowIndex + 1) % glowPalette.length;
        brushColor = glowPalette[glowIndex];
    }

    function saveCanvasBoth() {
        const dataUrl = canvas.toDataURL('image/png');
        socket.emit('save_canvas', { image: dataUrl });

        const link = document.createElement('a');
        link.download = `drawing_${Date.now()}.png`;
        link.href = dataUrl;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    function drawOn(ctx, x1, y1, x2, y2) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([]);

        if (ctx === trackingContext) {
            const accentA = glowPalette[(glowIndex + 2) % glowPalette.length];
            const accentB = glowPalette[(glowIndex + 4) % glowPalette.length];

            // Wide soft aura
            ctx.beginPath();
            ctx.globalCompositeOperation = 'screen';
            ctx.lineWidth = brushSize + 14;
            ctx.shadowBlur = 34;
            ctx.shadowColor = brushColor;
            ctx.strokeStyle = 'rgba(170, 240, 255, 0.28)';
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.closePath();

            // Accent glow A
            ctx.beginPath();
            ctx.lineWidth = brushSize + 8;
            ctx.shadowBlur = 24;
            ctx.shadowColor = accentA;
            ctx.strokeStyle = accentA;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.closePath();

            // Accent glow B
            ctx.beginPath();
            ctx.lineWidth = brushSize + 5;
            ctx.shadowBlur = 18;
            ctx.shadowColor = accentB;
            ctx.strokeStyle = accentB;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.closePath();

            // Bright center filament
            ctx.beginPath();
            ctx.lineWidth = brushSize;
            ctx.shadowBlur = 8;
            ctx.shadowColor = '#ffffff';
            ctx.strokeStyle = '#f7fdff';
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.closePath();
        } else {
            // Keep white canvas clear and readable while matching selected brush color.
            ctx.beginPath();
            ctx.globalCompositeOperation = 'source-over';
            ctx.lineWidth = brushSize + 1;
            ctx.shadowBlur = 4;
            ctx.shadowColor = brushColor;
            ctx.strokeStyle = brushColor;
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.closePath();
        }
    }

    function drawInterpolatedLine(x1, y1, x2, y2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const distance = Math.hypot(dx, dy);
        // Dense interpolation prevents dotted-looking gaps on fast motion.
        const segments = Math.max(1, Math.ceil(distance));

        let prevX = x1;
        let prevY = y1;
        for (let i = 1; i <= segments; i++) {
            const t = i / segments;
            const nx = x1 + (dx * t);
            const ny = y1 + (dy * t);
            drawOn(context, prevX, prevY, nx, ny);
            drawOn(trackingContext, prevX, prevY, nx, ny);
            prevX = nx;
            prevY = ny;
        }
    }

    function renderLoop() {
        if (isDrawing && targetX !== null && targetY !== null) {
            if (smoothX === null || smoothY === null) {
                smoothX = targetX;
                smoothY = targetY;
            }

            smoothX = (smoothX * 0.3) + (targetX * 0.7);
            smoothY = (smoothY * 0.3) + (targetY * 0.7);

            drawInterpolatedLine(lastX, lastY, smoothX, smoothY);
            lastX = smoothX;
            lastY = smoothY;
        }

        requestAnimationFrame(renderLoop);
    }

    socket.on('connect', () => {
        console.log('Connected to server');
    });

    socket.on('video_frame', (data) => {
        videoStream.src = 'data:image/jpeg;base64,' + data.image;
    });

    socket.on('save_result', (data) => {
        if (data.ok) {
            console.log(data.message);
            setDrawStatus('ready');
        } else {
            console.error(data.message);
            setDrawStatus('ready');
        }
    });

    socket.on('clear_history_result', (data) => {
        alert(data.message);
        setDrawStatus('ready');
    });

    socket.on('hand_position', (data) => {
        if (isDrawing) {
            targetX = data.x * canvas.width;
            targetY = data.y * canvas.height;
        }
    });

    socket.on('gesture', (data) => {
        const { action, x, y } = data;
        const canvasX = x * canvas.width;
        const canvasY = y * canvas.height;

        switch (action) {
            case 'draw':
                if (!isDrawing) {
                    smoothX = canvasX;
                    smoothY = canvasY;
                    targetX = canvasX;
                    targetY = canvasY;
                    lastX = canvasX;
                    lastY = canvasY;
                    isDrawing = true;
                    setDrawStatus('active');
                }
                break;
            case 'clear':
                isDrawing = false;
                setDrawStatus('clearing');
                smoothX = null;
                smoothY = null;
                targetX = null;
                targetY = null;
                if (Date.now() - lastClearAt > 1200) {
                    lastClearAt = Date.now();
                    clearAllCanvases();
                    setTimeout(() => setDrawStatus('ready'), 1000);
                }
                break;
            case 'pause':
                isDrawing = false;
                setDrawStatus('ready');
                targetX = null;
                targetY = null;
                break;
            case 'save':
                isDrawing = false;
                setDrawStatus('saving');
                targetX = null;
                targetY = null;
                if (Date.now() - lastSaveAt > 1500) {
                    lastSaveAt = Date.now();
                    saveCanvasBoth();
                }
                break;
            case 'change_color':
                isDrawing = false;
                setDrawStatus('ready');
                if (Date.now() - lastColorChangeAt > 700) {
                    lastColorChangeAt = Date.now();
                    showColorPopup();
                }
                break;
            default:
                // Keep current mode; do not abruptly stop drawing on brief detection drops.
                break;
        }
    });

    // UI Buttons
    drawModeButton.addEventListener('click', () => {
        isDrawing = true;
        setDrawStatus('active');
    });
    changeColorButton.addEventListener('click', cycleColor);
    clearButton.addEventListener('click', () => {
        clearAllCanvases();
        setDrawStatus('clearing');
        setTimeout(() => setDrawStatus('ready'), 800);
    });
    saveButton.addEventListener('click', () => {
        setDrawStatus('saving');
        saveCanvasBoth();
    });
    clearHistoryButton.addEventListener('click', () => {
        if (confirm('Are you sure you want to delete ALL drawing history from the server?')) {
            setDrawStatus('clearing');
            socket.emit('clear_history');
        }
    });

    colorChoices.forEach((btn) => {
        btn.addEventListener('click', () => {
            brushColor = btn.dataset.color;
            const idx = glowPalette.indexOf(brushColor);
            if (idx !== -1) {
                glowIndex = idx;
            }
            hideColorPopup();
            isDrawing = true;
            setDrawStatus('active');
        });
    });

    // If user clicks outside popup, keep popup unless they select a color.
    colorPopup.addEventListener('click', (e) => {
        if (e.target === colorPopup) {
            e.stopPropagation();
        }
    });

    setDrawStatus('ready');
    renderLoop();
});