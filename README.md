# Viar Referrals Socket.IO Server

A lightweight Socket.IO server for real-time messaging in the Viar Referrals app.

## Features

- Real-time message delivery
- Typing indicators
- Read/delivered receipts
- Online/offline presence tracking
- Conversation management
- Persistent connections with auto-reconnect
- Firebase ID token authentication
- Basic rate limiting and payload limits

## Architecture

The Socket.IO server handles only live message delivery and presence tracking. Firestore remains the source of truth for:

- Message history
- Orders
- Referrals
- User profiles

## Quick Start

### Installation

```bash
cd socket_server
npm install
```

### Development

```bash
npm run dev
```

### Production

```bash
npm start
```

## Environment Variables

- `PORT`: Server port (default: 3001)
- `CORS_ORIGIN`: Comma-separated list of allowed origins (recommended in production)
- `RATE_LIMIT_PER_MINUTE`: Global HTTP rate limit per IP (default: 300)
- `FIREBASE_SERVICE_ACCOUNT_JSON`: Full Firebase service account JSON (stringified)
- `FIREBASE_PROJECT_ID`: Firebase project id (alternative to full JSON)
- `FIREBASE_CLIENT_EMAIL`: Firebase client email (alternative to full JSON)
- `FIREBASE_PRIVATE_KEY`: Firebase private key (alternative to full JSON, use `\n` for newlines)

## API Endpoints

### Health Check

```http
GET /health
```

Returns server status and metrics.

## Socket Events

### Client to Server

#### Authentication

```javascript
// Provide Firebase ID token (preferred, from socket auth)
const socket = io(SERVER_URL, {
  auth: { token: firebaseIdToken }
});

// Optional re-auth event (refresh token)
socket.emit('authenticate', { token: firebaseIdToken });

// Join conversation
socket.emit('join_conversation', { otherUserId: 'user456' });

// Send message
socket.emit('send_message', {
  receiverId: 'user456',
  text: 'Hello!',
  messageId: 'msg789'
});

// Typing indicator
socket.emit('typing', { receiverId: 'user456', isTyping: true });

// Message read
socket.emit('message_read', {
  messageId: 'msg789',
  receiverId: 'user456'
});

// Get online status
socket.emit('get_online_status', { userId: 'user456' });
```

### Server to Client

#### Authentication

```javascript
// Authentication successful
socket.on('authenticated', (data) => {
  console.log('Authenticated:', data);
});

// Authentication error
socket.on('authentication_error', (error) => {
  console.error('Auth error:', error);
});
```

#### Messaging

```javascript
// New message received
socket.on('new_message', (message) => {
  console.log('New message:', message);
});

// Message delivered
socket.on('message_delivered', (data) => {
  console.log('Message delivered:', data);
});

// Message read
socket.on('message_read', (data) => {
  console.log('Message read:', data);
});
```

#### Presence

```javascript
// User online
socket.on('user_online', (data) => {
  console.log('User online:', data.userId);
});

// User offline
socket.on('user_offline', (data) => {
  console.log('User offline:', data.userId);
});

// User typing
socket.on('user_typing', (data) => {
  console.log('User typing:', data.userId, data.isTyping);
});

// Online status
socket.on('online_status', (data) => {
  console.log('Online status:', data.userId, data.isOnline);
});
```

## Message Structure

```javascript
{
  messageId: 'unique-message-id',
  senderId: 'user123',
  receiverId: 'user456',
  text: 'Message content',
  timestamp: 1672531200000,
  status: 'sent' | 'delivered' | 'read'
}
```

## Deployment

### Deploy to Render

1. Create a new Web Service on Render
2. Connect your Git repository
3. Configure the following:
   - Build Command: `cd socket_server && npm install`
   - Start Command: `cd socket_server && npm start`
4. Set environment variables if needed
5. Deploy

### Environment Requirements

- Node.js 16.0 or higher
- 512MB RAM minimum
- 1GB storage minimum

## Monitoring

Check server status:

```bash
curl https://your-render-app-url/health
```

## Security Notes

- Firebase ID token authentication is required
- CORS should be locked down in production with `CORS_ORIGIN`
- Rate limiting is enabled, adjust via `RATE_LIMIT_PER_MINUTE`

## License

MIT
