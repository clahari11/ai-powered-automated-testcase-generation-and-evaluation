# AI-Powered Automated Test Case Generation and Evaluation

An AI-powered platform that transforms natural language requirements into structured specifications, generates test cases, and helps developers generate and evaluate code automatically.

## Overview

This project aims to simplify software development and testing by using Large Language Models (LLMs) to refine user requirements, generate test cases, and evaluate code based on expected outputs.

The platform uses locally hosted AI models through Ollama, allowing AI-powered functionality without depending on external AI APIs.

## Key Features

- **Requirement Refinement:** Converts user prompts into clear and structured requirements.
- **Automated Test Case Generation:** Generates test cases based on refined requirements.
- **User Confirmation:** Allows users to review and edit generated test cases.
- **AI Code Generation:** Generates code based on the requirements.
- **Code Execution:** Supports Python and JavaScript code execution.
- **Test Evaluation:** Compares expected and actual outputs to determine test results.
- **AI Feedback:** Provides suggestions based on test execution results.

## Workflow

1. User enters a natural language prompt.
2. AI refines the requirements.
3. AI generates relevant test cases.
4. User reviews and confirms the test cases.
5. Code is generated or written by the user.
6. The code is executed against the generated test cases.
7. Results are evaluated and feedback is provided.

## Technologies Used

- React
- TypeScript
- TanStack Start
- Tailwind CSS
- Zustand
- Ollama
- Mistral
- Qwen 2.5 Coder
- Python
- JavaScript

## AI Models

The project uses locally hosted models through Ollama:

- **Mistral:** Used for general language understanding and requirement refinement.
- **Qwen 2.5 Coder:** Used for code-focused generation tasks.

## Getting Started

### Prerequisites

- Node.js
- npm
- Ollama

### Installation

Clone the repository:

```bash
git clone https://github.com/clahari11/ai-powered-automated-testcase-generation-and-evaluation.git
```

Navigate to the project directory:

```bash
cd ai-powered-automated-testcase-generation-and-evaluation
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Make sure Ollama is installed and the required models are downloaded before using the AI features.

## Project Objective

To develop an AI-powered platform that reduces manual effort in requirement analysis, test case creation, code generation, and software testing through automated evaluation and feedback.

## Future Enhancements

- Improve test case generation accuracy.
- Support additional programming languages.
- Enhance code evaluation and feedback.
- Improve test coverage and reporting.

---

**AI-Powered Automated Test Case Generation and Evaluation**
