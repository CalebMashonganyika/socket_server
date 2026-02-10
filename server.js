const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const admin = require('firebase-admin');
require('dotenv').config();

const app = express();
app.use(helmet());
app.use(express.json({ limit: '1mb' }));
app.set('trust proxy', 1);

const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const corsOptions = {
  origin: allowedOrigins.length > 0 ? allowedOrigins : '*',
  methods: ['GET', 'POST'],
};

app.use(cors(corsOptions));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_PER_MINUTE || 300),
});
app.use(apiLimiter);

const firebaseServiceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const firebaseProjectId = process.env.FIREBASE_PROJECT_ID;
const firebaseClientEmail = process.env.FIREBASE_CLIENT_EMAIL;
const firebasePrivateKey = process.env.FIREBASE_PRIVATE_KEY;

if (!admin.apps.length) {
  if (firebaseServiceAccountJson) {
    const serviceAccount = JSON.parse(firebaseServiceAccountJson);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  } else if (firebaseProjectId && firebaseClientEmail && firebasePrivateKey) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: firebaseProjectId,
        clientEmail: firebaseClientEmail,
        privateKey: firebasePrivateKey.replace(/\\n/g, '\n'),
      }),
    });
  } else {
    admin.initializeApp();
  }
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: corsOptions,
  maxHttpBufferSize: 1e6,
});

// Store online users (userId -> socketId)
const onlineUsers = new Map();

// Store active conversations (conversationId -> [userId1, userId2])
const conversations = new Map();

// Generate conversation ID from two user IDs
const generateConversationId = (userId1, userId2) => {
  return [userId1, userId2].sort().join('_');
};

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    onlineUsers: onlineUsers.size,
    conversations: conversations.size,
    timestamp: new Date().toISOString()
  });
});

const eventBuckets = new Map();
const isRateLimited = (socketId, key, limit, windowMs) => {
  const now = Date.now();
  const bucketKey = `${socketId}:${key}`;
  const bucket = eventBuckets.get(bucketKey) || { count: 0, start: now };
  if (now - bucket.start > windowMs) {
    bucket.count = 0;
    bucket.start = now;
  }
  bucket.count += 1;
  eventBuckets.set(bucketKey, bucket);
  return bucket.count > limit;
};

const getTokenFromSocket = (socket) => {
  const authToken = socket.handshake.auth?.token;
  const header = socket.handshake.headers?.authorization;
  if (authToken) return authToken;
  if (header && header.startsWith('Bearer ')) return header.slice(7);
  return null;
};

io.use(async (socket, next) => {
  try {
    const token = getTokenFromSocket(socket);
    if (!token) return next(new Error('unauthorized'));
    const decoded = await admin.auth().verifyIdToken(token);
    socket.userId = decoded.uid;
    socket.user = decoded;
    return next();
  } catch (error) {
    return next(new Error('unauthorized'));
  }
});

io.on('connection', (socket) => {
  console.log('New client connected:', socket.id);

  if (socket.userId) {
    onlineUsers.set(socket.userId, socket.id);
    socket.emit('authenticated', {
      message: 'Authentication successful',
      onlineUsers: Array.from(onlineUsers.keys()),
    });
    socket.broadcast.emit('user_online', { userId: socket.userId });
  }

  // Authenticate user
  socket.on('authenticate', async (data) => {
    try {
      const token = data?.token;
      if (!token && !socket.userId) {
        socket.emit('authentication_error', { message: 'Token is required' });
        return;
      }

      if (token) {
        const decoded = await admin.auth().verifyIdToken(token);
        socket.userId = decoded.uid;
        socket.user = decoded;
      }

      onlineUsers.set(socket.userId, socket.id);
      socket.emit('authenticated', {
        message: 'Authentication successful',
        onlineUsers: Array.from(onlineUsers.keys()),
      });
      socket.broadcast.emit('user_online', { userId: socket.userId });
    } catch (error) {
      socket.emit('authentication_error', { message: 'Invalid token' });
    }
  });

  // Join conversation
  socket.on('join_conversation', (data) => {
    const { otherUserId } = data;
    const userId = socket.userId;
    
    if (!userId || !otherUserId) {
      console.error('Missing user IDs for join_conversation');
      return;
    }

    const conversationId = generateConversationId(userId, otherUserId);
    socket.join(conversationId);
    console.log(`User ${userId} joined conversation ${conversationId}`);

    // Store conversation
    if (!conversations.has(conversationId)) {
      conversations.set(conversationId, [userId, otherUserId]);
    }

    socket.emit('joined_conversation', { conversationId });
  });

  // Send message
  socket.on('send_message', (data) => {
    if (isRateLimited(socket.id, 'send_message', 60, 60 * 1000)) {
      return;
    }

    const { receiverId, text, messageId } = data;
    const senderId = socket.userId;
    
    if (!senderId || !receiverId || !text || typeof text !== 'string') {
      console.error('Missing required fields for send_message');
      return;
    }

    if (text.length > 2000) {
      console.error('Message too long');
      return;
    }

    const conversationId = generateConversationId(senderId, receiverId);
    const message = {
      messageId: messageId || Date.now().toString(),
      senderId,
      receiverId,
      text,
      timestamp: Date.now(),
      status: 'sent'
    };

    // Send message to receiver if online
    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('new_message', message);
      message.status = 'delivered';
    }

    // Send delivery status to sender
    socket.emit('message_delivered', { 
      messageId: message.messageId,
      status: message.status
    });

    console.log(`Message from ${senderId} to ${receiverId}: ${text.substring(0, 50)}${text.length > 50 ? '...' : ''}`);
  });

  // Typing indicator
  socket.on('typing', (data) => {
    if (isRateLimited(socket.id, 'typing', 10, 5 * 1000)) {
      return;
    }

    const { receiverId, isTyping } = data;
    const senderId = socket.userId;
    
    if (!senderId || !receiverId) {
      console.error('Missing user IDs for typing');
      return;
    }

    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('user_typing', { 
        userId: senderId, 
        isTyping 
      });
    }
  });

  // Message read
  socket.on('message_read', (data) => {
    const { messageId, receiverId } = data;
    const senderId = socket.userId;
    
    if (!senderId || !receiverId || !messageId) {
      console.error('Missing required fields for message_read');
      return;
    }

    const receiverSocketId = onlineUsers.get(receiverId);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit('message_read', { 
        messageId,
        status: 'read'
      });
    }
  });

  // Get online status
  socket.on('get_online_status', (data) => {
    const { userId } = data;
    const isOnline = onlineUsers.has(userId);
    
    socket.emit('online_status', { 
      userId, 
      isOnline 
    });
  });

  // Disconnect handler
  socket.on('disconnect', () => {
    if (socket.userId) {
      console.log('User disconnected:', socket.userId);
      onlineUsers.delete(socket.userId);
      socket.broadcast.emit('user_offline', { userId: socket.userId });
    } else {
      console.log('Client disconnected without authentication:', socket.id);
    }

    for (const key of eventBuckets.keys()) {
      if (key.startsWith(`${socket.id}:`)) {
        eventBuckets.delete(key);
      }
    }
  });

  // Error handler
  socket.on('error', (error) => {
    console.error('Socket error:', error);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Socket.IO server running on port ${PORT}`);
});
