from flask import Flask, render_template
from flask_socketio import SocketIO, emit
import cv2
import mediapipe as mp
import numpy as np
import os
import time
import threading
import base64

app = Flask(__name__)
app.config['SEND_FILE_MAX_AGE_DEFAULT'] = 0
socketio = SocketIO(app, async_mode='threading')

mp_hands = mp.solutions.hands
hands = mp_hands.Hands(
    static_image_mode=False,
    max_num_hands=1,
    min_detection_confidence=0.7,
    min_tracking_confidence=0.5
)

# Ensure drawings directory exists
DRAWINGS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'drawings')
os.makedirs(DRAWINGS_DIR, exist_ok=True)

cap = cv2.VideoCapture(0, cv2.CAP_DSHOW)
if not cap.isOpened():
    cap = cv2.VideoCapture(0)
cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)

thread = None
thread_lock = threading.Lock()

def get_gesture(hand_landmarks):
    landmarks = hand_landmarks.landmark
    
    # Finger states
    thumb_tip = landmarks[4]
    index_tip = landmarks[8]
    middle_tip = landmarks[12]
    ring_tip = landmarks[16]
    pinky_tip = landmarks[20]

    thumb_mcp = landmarks[2]
    index_mcp = landmarks[5]
    middle_mcp = landmarks[9]
    ring_mcp = landmarks[13]
    pinky_mcp = landmarks[17]

    # Index finger up
    if index_tip.y < index_mcp.y and middle_tip.y > middle_mcp.y and pinky_tip.y > pinky_mcp.y:
        return "draw"
    
    # Index+middle combo is ignored to avoid accidental mode switches.
    if index_tip.y < index_mcp.y and middle_tip.y < middle_mcp.y and pinky_tip.y > pinky_mcp.y:
        return None

    # Fist changes brush color
    if index_tip.y > index_mcp.y and middle_tip.y > middle_mcp.y and ring_tip.y > ring_mcp.y and pinky_tip.y > pinky_mcp.y:
        return "change_color"

    # Thumb up (Save)
    if thumb_tip.y < thumb_mcp.y and index_tip.y > index_mcp.y and middle_tip.y > middle_mcp.y and ring_tip.y > ring_mcp.y:
        return "save"

    # Open palm (Clear)
    if index_tip.y < index_mcp.y and middle_tip.y < middle_mcp.y and ring_tip.y < ring_mcp.y and pinky_tip.y < pinky_mcp.y:
        # Check if they are truly spread out
        if abs(index_tip.x - pinky_tip.x) > 0.2:
            return "clear"

    return None

def gesture_recognition_thread():
    global cap
    if not cap.isOpened():
        print("Error: Camera not found or could not be opened.")
        return

    print("Camera opened successfully. Starting gesture recognition thread.")
    fail_count = 0
    last_non_draw_action = None
    last_non_draw_time = 0.0
    while True:
        success, frame = cap.read()
        if not success:
            print("Error: Failed to read frame from camera.")
            fail_count += 1
            if fail_count >= 8:
                try:
                    cap.release()
                except Exception:
                    pass
                cap = cv2.VideoCapture(0, cv2.CAP_DSHOW)
                if not cap.isOpened():
                    cap = cv2.VideoCapture(0)
                cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
                fail_count = 0
            socketio.sleep(0.1)
            continue
        fail_count = 0

        # Flip the frame horizontally to create a non-mirrored view
        frame = cv2.flip(frame, 1)

        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        results = hands.process(rgb_frame)

        # Always send hand position for continuous drawing
        if results.multi_hand_landmarks:
            for hand_landmarks in results.multi_hand_landmarks:
                # Get index finger tip position for drawing
                index_tip = hand_landmarks.landmark[8]
                x = index_tip.x
                y = index_tip.y
                
                # Send hand position for continuous tracking
                socketio.emit('hand_position', {'x': x, 'y': y})
                
                # Also detect specific gestures for actions
                gesture = get_gesture(hand_landmarks)
                if gesture:
                    if gesture == 'draw':
                        socketio.emit('gesture', {'action': gesture, 'x': x, 'y': y})
                    else:
                        now = time.time()
                        if gesture != last_non_draw_action or (now - last_non_draw_time) > 1.0:
                            socketio.emit('gesture', {'action': gesture, 'x': x, 'y': y})
                            last_non_draw_action = gesture
                            last_non_draw_time = now
        
        # Encode frame to JPEG and send to client
        ret, buffer = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
        if ret:
            frame_bytes = buffer.tobytes()
            frame_b64 = base64.b64encode(frame_bytes).decode('utf-8')
            socketio.emit('video_frame', {'image': frame_b64})

        socketio.sleep(0.033)  # ~30 FPS

@app.route('/')
def index():
    return render_template('index.html')


@app.after_request
def add_no_cache_headers(response):
    response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
    response.headers['Pragma'] = 'no-cache'
    response.headers['Expires'] = '0'
    return response

@socketio.on('connect')
def connect():
    global thread
    with thread_lock:
        if thread is None:
            thread = socketio.start_background_task(target=gesture_recognition_thread)
    emit('response', {'data': 'Connected'})


@socketio.on('save_canvas')
def save_canvas(data):
    image_data = data.get('image', '')
    if not image_data.startswith('data:image/png;base64,'):
        emit('save_result', {'ok': False, 'message': 'Invalid image data'})
        return

    encoded = image_data.split(',', 1)[1]
    drawings_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'drawings')
    os.makedirs(drawings_dir, exist_ok=True)
    filename = f"drawing_{int(time.time() * 1000)}.png"
    file_path = os.path.join(drawings_dir, filename)

    try:
        with open(file_path, 'wb') as f:
            f.write(base64.b64decode(encoded))
        emit('save_result', {'ok': True, 'message': f'Saved: {filename}', 'path': file_path})
    except Exception as e:
        emit('save_result', {'ok': False, 'message': str(e)})

@socketio.on('clear_history')
def handle_clear_history():
    drawings_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'drawings')
    if not os.path.exists(drawings_dir):
        emit('clear_history_result', {'ok': True, 'message': 'History already empty'})
        return
    
    try:
        files = os.listdir(drawings_dir)
        count = 0
        for f in files:
            if f.endswith('.png'):
                os.remove(os.path.join(drawings_dir, f))
                count += 1
        emit('clear_history_result', {'ok': True, 'message': f'Deleted {count} files'})
    except Exception as e:
        emit('clear_history_result', {'ok': False, 'message': str(e)})

if __name__ == '__main__':
    socketio.run(app, host='0.0.0.0', port=5000, debug=False, use_reloader=False, allow_unsafe_werkzeug=True)