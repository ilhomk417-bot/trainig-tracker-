(() => {
  'use strict';

  /* ========================================================================
     1. Хранилище (Storage)
     ======================================================================== */
  const STORAGE_KEY = 'workout-tracker-v1';

  /**
   * Загружает состояние из localStorage.
   * При отсутствии данных или ошибке парсинга возвращает пустую структуру.
   */
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return { workouts: [] };
      }
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.workouts)) {
        return { workouts: [] };
      }
      return parsed;
    } catch {
      return { workouts: [] };
    }
  }

  /**
   * Сохраняет состояние в localStorage с обработкой переполнения квоты.
   */
  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (err) {
      alert('Ошибка: недостаточно места в хранилище браузера');
      return false;
    }
  }

  /* ========================================================================
     2. Утилиты (Utilities)
     ======================================================================== */

  /**
   * Генерирует уникальный идентификатор через crypto.randomUUID()
   * с фоллбеком на Date.now() + Math.random().
   */
  function uid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  /**
   * Возвращает сегодняшнюю дату в формате YYYY-MM-DD.
   */
  function getTodayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * Форматирует дату YYYY-MM-DD в вид "ДД месяц ГГГГ" (русская локаль).
   */
  function formatDateLong(dateStr) {
    if (!dateStr) return '';
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    if (Number.isNaN(date.getTime())) return dateStr;
    return date.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
  }

  /**
   * Форматирует дату YYYY-MM-DD в вид "ДД.ММ" для оси X графика.
   */
  function formatDateShort(dateStr) {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[2]}.${parts[1]}`;
  }

  /**
   * Форматирует число (убирает лишние нули после запятой).
   */
  function formatNumber(num) {
    return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
  }

  /**
   * Экранирует HTML-символы для безопасной вставки в DOM.
   */
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  let toastTimer = null;
  function showToast(message) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('show');
    }, 2600);
  }

  /**
   * Обновляет список подсказок <datalist id="exercise-suggestions">
   * на основе всех сохранённых тренировок.
   */
  function updateExerciseSuggestions() {
    const datalist = document.getElementById('exercise-suggestions');
    if (!datalist) return;
    const state = loadState();
    const names = new Set();

    state.workouts.forEach((workout) => {
      if (!Array.isArray(workout.exercises)) return;
      workout.exercises.forEach((ex) => {
        const trimmed = (ex.name || '').trim();
        if (trimmed) names.add(trimmed);
      });
    });

    const sorted = Array.from(names).sort((a, b) => a.localeCompare(b, 'ru'));
    datalist.innerHTML = sorted
      .map((name) => `<option value="${escapeHtml(name)}">`)
      .join('');
  }

  /* ========================================================================
     3. Вкладки (Tabs Navigation)
     ======================================================================== */
  const tabButtons = document.querySelectorAll('.tab-btn');
  const tabSections = document.querySelectorAll('.tab-section');

  function switchTab(targetId) {
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === targetId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });

    tabSections.forEach((section) => {
      section.classList.toggle('active', section.id === targetId);
    });

    if (targetId === 'tab-history') {
      renderHistory();
    } else if (targetId === 'tab-progress') {
      renderProgressTab();
    }
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  /* ========================================================================
     4. Форма "Новая тренировка" (New Workout Form)
     ======================================================================== */
  const workoutForm = document.getElementById('workout-form');
  const workoutNameInput = document.getElementById('workout-name');
  const workoutDateInput = document.getElementById('workout-date');
  const exercisesContainer = document.getElementById('exercises-container');
  const addExerciseBtn = document.getElementById('add-exercise-btn');

  /**
   * Создаёт строку подхода для таблицы упражнения.
   */
  function createSetRow(setNumber) {
    const tr = document.createElement('tr');
    tr.className = 'set-row';
    tr.innerHTML = `
      <td class="col-num">${setNumber}</td>
      <td>
        <input
          type="number"
          class="set-reps"
          min="0"
          step="0.5"
          placeholder="0"
          aria-label="Повторения"
        >
      </td>
      <td>
        <input
          type="number"
          class="set-weight"
          min="0"
          step="0.5"
          placeholder="0"
          aria-label="Вес в кг"
        >
      </td>
      <td class="col-action">
        <button type="button" class="remove-set-btn" title="Удалить подход" aria-label="Удалить подход">✕</button>
      </td>
    `;

    tr.querySelector('.remove-set-btn').addEventListener('click', () => {
      const tbody = tr.parentElement;
      tr.remove();
      renumberSets(tbody);
    });

    return tr;
  }

  /**
   * Пересчитывает нумерацию подходов в таблице упражнения.
   */
  function renumberSets(tbody) {
    if (!tbody) return;
    const rows = tbody.querySelectorAll('.set-row');
    rows.forEach((row, index) => {
      const numCell = row.querySelector('.col-num');
      if (numCell) {
        numCell.textContent = String(index + 1);
      }
    });
  }

  /**
   * Создаёт новый блок упражнения .exercise-block с одним пустым подходом.
   */
  function createExerciseBlock() {
    const block = document.createElement('div');
    block.className = 'exercise-block';
    block.innerHTML = `
      <div class="exercise-header">
        <input
          type="text"
          class="exercise-name-input"
          list="exercise-suggestions"
          placeholder="Название упражнения (например: Жим лёжа)"
          autocomplete="off"
        >
        <button type="button" class="remove-exercise-btn" title="Удалить упражнение" aria-label="Удалить упражнение">✕</button>
      </div>
      <table class="sets-table">
        <thead>
          <tr>
            <th class="col-num">№</th>
            <th>Повторения</th>
            <th>Вес (кг)</th>
            <th class="col-action">Удалить</th>
          </tr>
        </thead>
        <tbody class="sets-tbody"></tbody>
      </table>
      <button type="button" class="btn btn-secondary btn-sm add-set-btn">+ подход</button>
    `;

    const tbody = block.querySelector('.sets-tbody');
    tbody.appendChild(createSetRow(1));

    block.querySelector('.add-set-btn').addEventListener('click', () => {
      const nextNum = tbody.querySelectorAll('.set-row').length + 1;
      tbody.appendChild(createSetRow(nextNum));
    });

    block.querySelector('.remove-exercise-btn').addEventListener('click', () => {
      block.remove();
    });

    return block;
  }

  /**
   * Сбрасывает форму "Новая тренировка" в исходное состояние.
   */
  function resetWorkoutForm() {
    workoutNameInput.value = '';
    workoutDateInput.value = getTodayISO();
    exercisesContainer.innerHTML = '';
    exercisesContainer.appendChild(createExerciseBlock());
  }

  addExerciseBtn.addEventListener('click', () => {
    exercisesContainer.appendChild(createExerciseBlock());
  });

  workoutForm.addEventListener('submit', (e) => {
    e.preventDefault();

    const name = workoutNameInput.value.trim();
    const date = workoutDateInput.value.trim();

    if (!name || !date) {
      alert('Пожалуйста, заполните название тренировки и дату.');
      return;
    }

    const exerciseBlocks = exercisesContainer.querySelectorAll('.exercise-block');
    const exercises = [];

    exerciseBlocks.forEach((block) => {
      const exName = block.querySelector('.exercise-name-input').value.trim();
      const setRows = block.querySelectorAll('.set-row');
      const sets = [];

      setRows.forEach((row) => {
        const reps = Number(row.querySelector('.set-reps').value) || 0;
        const weight = Number(row.querySelector('.set-weight').value) || 0;

        if (reps > 0 || weight > 0) {
          sets.push({ reps, weight });
        }
      });

      // Фильтрация упражнений с пустым массивом подходов или без названия
      if (exName && sets.length > 0) {
        exercises.push({
          id: uid(),
          name: exName,
          sets
        });
      }
    });

    if (exercises.length === 0) {
      alert('Добавьте минимум 1 упражнение с названием и хотя бы 1 заполненным подходом (вес > 0 или повторения > 0).');
      return;
    }

    const newWorkout = {
      id: uid(),
      name,
      date,
      createdAt: Date.now(),
      exercises
    };

    const state = loadState();
    state.workouts.unshift(newWorkout);

    if (saveState(state)) {
      updateExerciseSuggestions();
      resetWorkoutForm();
      showToast('Тренировка сохранена!');
    }
  });

  /* ========================================================================
     5. История (History Module)
     ======================================================================== */
  const historySearchInput = document.getElementById('history-search');
  const historyListEl = document.getElementById('history-list');

  function getSortedWorkouts(workouts) {
    return [...workouts].sort((a, b) => {
      if (a.date !== b.date) {
        return b.date.localeCompare(a.date);
      }
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  function renderHistory() {
    const state = loadState();
    const query = historySearchInput.value.trim().toLowerCase();
    const sorted = getSortedWorkouts(state.workouts);

    const filtered = query
      ? sorted.filter((w) => {
          const matchWorkout = (w.name || '').toLowerCase().includes(query);
          const matchExercise = (w.exercises || []).some((ex) =>
            (ex.name || '').toLowerCase().includes(query)
          );
          return matchWorkout || matchExercise;
        })
      : sorted;

    if (state.workouts.length === 0) {
      historyListEl.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-icon" aria-hidden="true">📋</span>
          Пока нет сохранённых тренировок. Создайте первую во вкладке «Новая»!
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      historyListEl.innerHTML = `
        <div class="empty-state">
          <span class="empty-state-icon" aria-hidden="true">🔎</span>
          По вашему запросу ничего не найдено.
        </div>
      `;
      return;
    }

    historyListEl.innerHTML = '';

    filtered.forEach((workout) => {
      const exercises = workout.exercises || [];
      let totalSets = 0;
      let totalVolume = 0;

      exercises.forEach((ex) => {
        const sets = ex.sets || [];
        totalSets += sets.length;
        sets.forEach((s) => {
          totalVolume += (Number(s.reps) || 0) * (Number(s.weight) || 0);
        });
      });

      const card = document.createElement('article');
      card.className = 'workout-card';

      const detailsHtml = exercises
        .map((ex) => {
          const chips = (ex.sets || [])
            .map(
              (s, idx) =>
                `<span class="set-chip">#${idx + 1}: ${formatNumber(s.reps)}×${formatNumber(s.weight)} кг</span>`
            )
            .join('');
          return `
            <div class="detail-exercise">
              <div class="detail-exercise-name">${escapeHtml(ex.name)}</div>
              <div class="set-chips">${chips}</div>
            </div>
          `;
        })
        .join('');

      card.innerHTML = `
        <div class="workout-card-top">
          <div class="workout-card-title-wrap">
            <h3 class="workout-card-title">${escapeHtml(workout.name)}</h3>
            <div class="workout-card-date">${escapeHtml(formatDateLong(workout.date))}</div>
          </div>
          <button type="button" class="btn-ghost-danger delete-workout-btn">Удалить</button>
        </div>
        <div class="workout-card-summary">
          ${exercises.length} упр. · ${totalSets} подходов · ${formatNumber(totalVolume)} кг общего объёма
        </div>
        <div class="workout-card-details">
          ${detailsHtml}
        </div>
      `;

      const deleteBtn = card.querySelector('.delete-workout-btn');
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`Удалить тренировку «${workout.name}»?`)) {
          const currentState = loadState();
          currentState.workouts = currentState.workouts.filter((w) => w.id !== workout.id);
          if (saveState(currentState)) {
            updateExerciseSuggestions();
            renderHistory();
            showToast('Тренировка удалена');
          }
        }
      });

      card.addEventListener('click', () => {
        card.classList.toggle('expanded');
      });

      historyListEl.appendChild(card);
    });
  }

  historySearchInput.addEventListener('input', renderHistory);

  /* ========================================================================
     6. Прогресс и график Canvas (Progress Module)
     ======================================================================== */
  const progressSelect = document.getElementById('progress-exercise-select');
  const progressCanvas = document.getElementById('progress-canvas');
  const progressStatsEl = document.getElementById('progress-stats');

  function renderProgressTab() {
    const state = loadState();
    const prevValue = progressSelect.value;
    const namesSet = new Set();

    state.workouts.forEach((w) => {
      (w.exercises || []).forEach((ex) => {
        const trimmed = (ex.name || '').trim();
        if (trimmed) namesSet.add(trimmed);
      });
    });

    const sortedNames = Array.from(namesSet).sort((a, b) => a.localeCompare(b, 'ru'));

    progressSelect.innerHTML = '<option value="">— Выберите упражнение —</option>';
    sortedNames.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      progressSelect.appendChild(opt);
    });

    if (prevValue && namesSet.has(prevValue)) {
      progressSelect.value = prevValue;
    } else if (sortedNames.length > 0 && !prevValue) {
      progressSelect.value = sortedNames[0];
    }

    updateProgressView();
  }

  function getExerciseProgressPoints(exerciseName) {
    if (!exerciseName) return [];
    const state = loadState();
    const target = exerciseName.toLowerCase();

    // Сортируем от старых к новым для хронологического графика
    const chronological = [...state.workouts].sort((a, b) => {
      if (a.date !== b.date) {
        return a.date.localeCompare(b.date);
      }
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    const points = [];
    chronological.forEach((workout) => {
      const matchingExercises = (workout.exercises || []).filter(
        (ex) => (ex.name || '').trim().toLowerCase() === target
      );
      if (matchingExercises.length === 0) return;

      let maxWeight = -Infinity;
      let hasValidWeight = false;

      matchingExercises.forEach((ex) => {
        (ex.sets || []).forEach((s) => {
          const w = Number(s.weight) || 0;
          if (w > 0) {
            hasValidWeight = true;
            if (w > maxWeight) maxWeight = w;
          }
        });
      });

      if (hasValidWeight) {
        points.push({
          date: workout.date,
          label: formatDateShort(workout.date),
          weight: maxWeight
        });
      }
    });

    return points;
  }

  function drawEmptyCanvasMessage(message) {
    const dpr = window.devicePixelRatio || 1;
    const rect = progressCanvas.parentElement.getBoundingClientRect();
    const width = Math.max(rect.width, 300);
    const height = Math.max(rect.height, 200);

    progressCanvas.width = width * dpr;
    progressCanvas.height = height * dpr;

    const ctx = progressCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(message, width / 2, height / 2);
  }

  function drawProgressChart(points) {
    if (!points || points.length === 0) {
      drawEmptyCanvasMessage('Нет данных для построения графика');
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const rect = progressCanvas.parentElement.getBoundingClientRect();
    const width = Math.max(rect.width, 300);
    const height = Math.max(rect.height, 220);

    progressCanvas.width = width * dpr;
    progressCanvas.height = height * dpr;

    const ctx = progressCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const pad = { top: 24, right: 24, bottom: 38, left: 52 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxWeight = Math.max(...points.map((p) => p.weight));
    const yMax = Math.max(maxWeight * 1.1, 10);
    const ySteps = 4;

    // Горизонтальная сетка и подписи оси Y
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#94a3b8';
    ctx.font = '12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= ySteps; i++) {
      const ratio = i / ySteps;
      const y = pad.top + plotH - ratio * plotH;
      const val = yMax * ratio;

      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();

      ctx.fillText(`${formatNumber(Math.round(val * 10) / 10)} кг`, pad.left - 8, y);
    }

    // Координаты точек
    const coords = points.map((p, idx) => {
      const x =
        points.length === 1
          ? pad.left + plotW / 2
          : pad.left + (idx / (points.length - 1)) * plotW;
      const y = pad.top + plotH - (p.weight / yMax) * plotH;
      return { x, y, point: p };
    });

    // Подписи оси X (если точек > 8, подписывать каждую N-ю)
    const labelStep = points.length > 8 ? Math.ceil(points.length / 8) : 1;
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    coords.forEach((c, idx) => {
      if (idx % labelStep === 0 || idx === coords.length - 1) {
        ctx.fillText(c.point.label, c.x, pad.top + plotH + 10);
      }
    });

    // Линия графика (#4ade80)
    if (coords.length > 1) {
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      coords.forEach((c, idx) => {
        if (idx === 0) ctx.moveTo(c.x, c.y);
        else ctx.lineTo(c.x, c.y);
      });
      ctx.stroke();
    }

    // Точки на пересечениях
    coords.forEach((c) => {
      ctx.beginPath();
      ctx.arc(c.x, c.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#4ade80';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#0f172a';
      ctx.stroke();
    });
  }

  function renderProgressStats(points) {
    if (!points || points.length === 0) {
      progressStatsEl.innerHTML = '';
      return;
    }

    const workoutsCount = points.length;
    const startWeight = points[0].weight;
    const currentWeight = points[points.length - 1].weight;
    const bestWeight = Math.max(...points.map((p) => p.weight));
    const delta = currentWeight - startWeight;
    const deltaSign = delta > 0 ? '+' : '';
    const deltaClass = delta >= 0 ? 'positive' : 'negative';

    progressStatsEl.innerHTML = `
      <div class="stat-card">
        <div class="stat-label">Тренировок</div>
        <div class="stat-value">${workoutsCount}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Старт</div>
        <div class="stat-value">${formatNumber(startWeight)} кг</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Сейчас</div>
        <div class="stat-value">${formatNumber(currentWeight)} кг</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Лучший результат</div>
        <div class="stat-value">${formatNumber(bestWeight)} кг</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Дельта</div>
        <div class="stat-value ${deltaClass}">${deltaSign}${formatNumber(delta)} кг</div>
      </div>
    `;
  }

  function updateProgressView() {
    const selected = progressSelect.value;
    if (!selected) {
      drawEmptyCanvasMessage('Нет данных для построения графика');
      progressStatsEl.innerHTML = '';
      return;
    }

    const points = getExerciseProgressPoints(selected);
    if (points.length === 0) {
      drawEmptyCanvasMessage('Нет данных для построения графика');
      progressStatsEl.innerHTML = '';
      return;
    }

    drawProgressChart(points);
    renderProgressStats(points);
  }

  progressSelect.addEventListener('change', updateProgressView);

  window.addEventListener('resize', () => {
    const progressSection = document.getElementById('tab-progress');
    if (progressSection && progressSection.classList.contains('active')) {
      updateProgressView();
    }
  });

  /* ========================================================================
     7. Инициализация приложения
     ======================================================================== */
  function init() {
    updateExerciseSuggestions();
    resetWorkoutForm();
  }

  init();
})();
